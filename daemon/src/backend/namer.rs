//! A short hidden call to the user's own model, for a thread's name (0058), a pull request's
//! guide (0095), and dictated text (PLX-1232): [`Backend::namer`](super::Backend::namer) starts
//! the CLI with no tools in an empty folder that holds the answer's JSON schema ([`SCHEMA_FILE`]),
//! [`ask`] writes it the prompt on stdin and reads its output until one line holds the answer, a
//! JSON object in that schema's shape. With no schema in the folder the model answers in plain
//! text, which takes one model call less, and the answer is `{"text": ...}`:
//!
//! - **Claude Code**: `claude -p --output-format json --json-schema <schema>`, whose one line is
//!   the `result` message, with the answer as its `structured_output`.
//! - **Codex**: `codex exec --json --output-schema <file>`, whose events are a line each; the
//!   answer is the text of the `agent_message` item.

use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tracing::warn;

use super::commands::{Parsed, read_answer, text, within};
use super::process::{Launcher, Process, ProcessSpec};

/// The file in the CLI's folder that holds the answer's JSON schema, such as [`schema`].
pub const SCHEMA_FILE: &str = "schema.json";

/// What the model answers.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Name {
    /// The thread's title.
    pub title: String,
    /// Its branch's name, which the caller makes a branch slug.
    pub branch: String,
}

/// A CLI started for one hidden call.
#[derive(Debug)]
pub struct NameProbe {
    /// The CLI. Dropping it kills its process group.
    pub process: Process,
    /// Reads one line of its output.
    pub parse: fn(&Value) -> Parsed<Value>,
    /// The same call without the arguments a CLI may refuse. [`ask`] runs it once if the CLI exits
    /// before answering.
    pub fallback: Option<(Launcher, ProcessSpec)>,
}

/// The JSON schema of [`Name`], a thread's name.
#[must_use]
pub fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {"title": {"type": "string"}, "branch": {"type": "string"}},
        "required": ["title", "branch"],
        "additionalProperties": false,
    })
}

/// Writes `prompt` to `probe`'s stdin, closes it, and reads lines until one holds the answer, for
/// at most `limit`, as a `T`. A CLI that exits first is run once more as `probe`'s `fallback`,
/// within the same `limit`. The CLI is killed with its process group once this returns.
///
/// # Errors
///
/// What the CLI answered instead, an answer that isn't a `T`, or that it exited or ran out of
/// time first.
pub async fn ask<T: DeserializeOwned>(
    mut probe: NameProbe,
    prompt: &str,
    limit: Duration,
) -> Result<T, String> {
    let read = async {
        let mut answer = attempt(&mut probe.process, prompt, probe.parse).await;
        if answer.is_err()
            && let Some((launcher, spec)) = &probe.fallback
        {
            warn!("a hidden call's CLI exited before answering, so plxd runs its fallback");
            probe.process = launcher.spawn(spec).map_err(|e| e.to_string())?;
            answer = attempt(&mut probe.process, prompt, probe.parse).await;
        }
        answer?
    };
    let answer = within(limit, read).await?;
    serde_json::from_value(answer).map_err(|e| e.to_string())
}

/// Writes `prompt` to `process` and reads its answer, as [`read_answer`] does.
async fn attempt(
    process: &mut Process,
    prompt: &str,
    parse: fn(&Value) -> Parsed<Value>,
) -> Result<Result<Value, String>, String> {
    if let Some(mut pipe) = process.take_stdin() {
        // A failed write means the CLI exited, which the output says. Dropping the pipe closes
        // stdin, which ends the prompt.
        let _ = pipe.write_all(prompt.as_bytes()).await;
    }
    read_answer(process, parse).await
}

/// Claude Code's `result` message: its `structured_output`, or its `result` text when it failed.
#[must_use]
pub fn claude(message: &Value) -> Parsed<Value> {
    if message["type"] != "result" {
        return None;
    }
    if message["is_error"] == true {
        return Some(Err(text(&message["result"])));
    }
    Some(Ok(message["structured_output"].clone()))
}

/// Claude Code's `result` message, for a call with no schema: its `result` text as `{"text": ...}`.
#[must_use]
pub fn claude_text(message: &Value) -> Parsed<Value> {
    if message["type"] != "result" {
        return None;
    }
    if message["is_error"] == true {
        return Some(Err(text(&message["result"])));
    }
    Some(Ok(json!({"text": message["result"]})))
}

/// Codex's `agent_message` item for a call with no schema: its text as `{"text": ...}`, or its
/// failed turn.
#[must_use]
pub fn codex_text(message: &Value) -> Parsed<Value> {
    match message["type"].as_str()? {
        "item.completed" if message["item"]["type"] == "agent_message" => {
            Some(Ok(json!({"text": message["item"]["text"]})))
        }
        "turn.failed" => Some(Err(text(&message["error"]["message"]))),
        _ => None,
    }
}

/// Codex's `agent_message` item, whose text is the answer, or its failed turn.
#[must_use]
pub fn codex(message: &Value) -> Parsed<Value> {
    match message["type"].as_str()? {
        "item.completed" if message["item"]["type"] == "agent_message" => {
            let answer = message["item"]["text"].as_str().unwrap_or_default();
            Some(serde_json::from_str(answer).map_err(|e| e.to_string()))
        }
        "turn.failed" => Some(Err(text(&message["error"]["message"]))),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_with_no_schema_answers_in_plain_text() {
        let answer = claude_text(&json!({"type": "result", "result": "Hello."}));
        assert_eq!(answer, Some(Ok(json!({"text": "Hello."}))));
        let failed = claude_text(&json!({"type": "result", "is_error": true, "result": "No."}));
        assert!(matches!(failed, Some(Err(_))));
        let item =
            json!({"type": "item.completed", "item": {"type": "agent_message", "text": "Hi."}});
        assert_eq!(codex_text(&item), Some(Ok(json!({"text": "Hi."}))));
        assert_eq!(claude_text(&json!({"type": "assistant"})), None);
    }
}
