//! The tools that make orchestrators and fill them (0114), and the one an orchestrator talks to the
//! user with. A thread gets `take_over`, which makes it an orchestrator that goes on with its chat,
//! and `orchestrator_create`, which makes a separate one from other threads. An orchestrator gets
//! `message_user`, `threads_adopt`, and `threads_release`, and `orchestrator_create` too. Its
//! children get none of them.

use parallax_protocol::methods::{
    OrchestratorAdopt, OrchestratorFork, OrchestratorFromThreads, OrchestratorRelease,
};
use parallax_protocol::{
    AgentPermission, OrchestratorAdoptParams, OrchestratorForkParams,
    OrchestratorFromThreadsParams, OrchestratorPermission, OrchestratorReleaseParams, RunId,
    ScopeId,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::thread::{Binding, find_run};
use super::{check_text, object, parse, pretty, tool};

/// The most text one message to the user carries, in bytes: under what an `agent.output` item
/// keeps of a tool's input, which is where the app reads it.
const MAX_MESSAGE_BYTES: usize = 24 * 1024;

/// The most suggested replies a message carries, and the most bytes of each.
const MAX_REPLIES: usize = 4;
const MAX_REPLY_BYTES: usize = 200;

/// What a thread outside an orchestrator is told, since the user asks for these in their own words.
pub const INSTRUCTIONS: &str = "You run as one thread in Parallax, beside the user's other threads: chats like this one, each with its own agent, listed by thread_list. When the user talks about their threads, they mean these. A thread can become an orchestrator, which looks after other threads for the user. When the user says they don't want to manage some threads anymore, or asks you to take over, manage, or look after an area or its threads, do it with take_over: find the threads they mean with thread_list, then call it, without asking first or offering another way to do it. When they ask to group threads under an orchestrator, or for a separate orchestrator thread, use orchestrator_create.";

/// What a thread outside an orchestrator gets.
pub const THREAD_TOOLS: &[&str] = &["take_over", "orchestrator_create"];
/// What an orchestrator gets.
pub const ORCHESTRATOR_TOOLS: &[&str] = &[
    "message_user",
    "threads_adopt",
    "threads_release",
    "orchestrator_create",
];

/// The tools a caller gets: `orchestrator` for one, or one of its children `in_orchestrator`.
#[must_use]
pub fn tools(in_orchestrator: bool, orchestrator: bool) -> &'static [&'static str] {
    match (in_orchestrator, orchestrator) {
        (_, true) => ORCHESTRATOR_TOOLS,
        (false, false) => THREAD_TOOLS,
        (true, false) => &[],
    }
}

/// `tools/list`'s entries for [`tools`].
#[must_use]
pub fn definitions(in_orchestrator: bool, orchestrator: bool) -> Vec<Value> {
    let threads =
        |what: &str| json!({"type": "array", "items": {"type": "string"}, "description": what});
    let name = json!({"type": "string", "description": "The orchestrator's name in the sidebar: the area it looks after, in a few words, such as Billing or Release 2.0."});
    tools(in_orchestrator, orchestrator)
        .iter()
        .map(|&wanted| match wanted {
            "take_over" => tool(
                wanted,
                "Become an orchestrator thread: one the user just talks to, which looks after other threads for them. Use it only when the user asks you to take over, manage, or look after an area or its threads. Your chat goes on in the orchestrator, and this thread, when it has its own worktree, and the threads you name become the ones it manages. Find those with thread_list and thread_read first: the threads the user means, on your repository, each with its own worktree. Once it returns, end your turn without another message: the orchestrator tells the user.",
                object(
                    json!({
                        "name": name,
                        "threads": threads("Run ids of the other threads to take over, from thread_list. Leave yours out."),
                    }),
                    &["name"],
                ),
                false,
            ),
            "orchestrator_create" => tool(
                wanted,
                "Make a new orchestrator thread that manages the threads you name, when the user asks to group threads under an orchestrator, or for a separate one. It shows up at the top of the user's sidebar, reads the threads, and talks to the user itself. The threads must be on one repository, each with its own worktree, and in no orchestrator. To take the threads over yourself, use take_over instead.",
                object(
                    json!({
                        "name": name,
                        "threads": threads("Run ids of the threads it manages, from thread_list: at least one."),
                    }),
                    &["name", "threads"],
                ),
                false,
            ),
            "message_user" => tool(
                wanted,
                "Send the user a message. It's the only thing of yours they see: your other text and your tool calls stay hidden while they talk to you. Write as a person texting a colleague: short, plain, the answer first. Markdown works, and a longer answer is fine when they ask for one. Name a thread as a link, [its title](thread:its-run-id), which shows as a chip they can click. Call it more than once in a turn when you have separate things to say, such as a quick word before work that takes a while.",
                object(
                    json!({
                        "text": {"type": "string", "description": "The message, in Markdown."},
                        "replies": {"type": "array", "items": {"type": "string"}, "maxItems": MAX_REPLIES, "description": "Up to 4 short replies to offer when you ask something with likely answers, each as the user would write it. Leave it out otherwise."},
                    }),
                    &["text"],
                ),
                false,
            ),
            "threads_adopt" => tool(
                wanted,
                "Take over threads that aren't yours yet, when the user asks you to manage them. Each must be on your repository, with its own worktree, and in no orchestrator. They become your children and leave the user's list.",
                object(
                    json!({"threads": threads("Run ids of the threads, from thread_list.")}),
                    &["threads"],
                ),
                false,
            ),
            _ => tool(
                wanted,
                "Give threads you were handed back to the user, when they ask for them. They go back to the user's list and are no longer yours. A thread you started yourself can't go back.",
                object(
                    json!({"threads": threads("Run ids of the threads.")}),
                    &["threads"],
                ),
                false,
            ),
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TakeOverArgs {
    name: String,
    #[serde(default)]
    threads: Vec<RunId>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArgs {
    name: String,
    threads: Vec<RunId>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageArgs {
    text: String,
    #[serde(default)]
    replies: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ThreadsArgs {
    threads: Vec<RunId>,
}

/// Runs tool `name`, one of [`tools`], for a caller whose orchestrator is `orchestrator`.
///
/// # Errors
///
/// What went wrong, for the model.
pub async fn call(
    binding: &Binding,
    orchestrator: Option<ScopeId>,
    name: &str,
    arguments: Value,
) -> Result<String, String> {
    let plxd = &binding.plxd;
    let mine = || orchestrator.ok_or_else(|| "only an orchestrator can do that".to_owned());
    match name {
        // The app shows it from the call itself, as it stands in the transcript.
        "message_user" => {
            let MessageArgs { text, replies } = parse(arguments)?;
            check_text("text", &text, MAX_MESSAGE_BYTES)?;
            if replies.len() > MAX_REPLIES {
                return Err(format!("replies must list at most {MAX_REPLIES}"));
            }
            for reply in &replies {
                check_text("each of replies", reply, MAX_REPLY_BYTES)?;
            }
            Ok("Sent.".to_owned())
        }
        "take_over" => {
            let TakeOverArgs { name, threads } = parse(arguments)?;
            let permission = mode(binding).await?;
            let mut threads: Vec<RunId> = threads
                .into_iter()
                .filter(|thread| *thread != binding.run)
                .collect();
            threads.insert(0, binding.run);
            let made = plxd
                .call::<OrchestratorFork>(OrchestratorForkParams {
                    id: ScopeId::generate(),
                    run_id: RunId::generate(),
                    name,
                    source: binding.run,
                    turn_id: None,
                    threads,
                    permission: Some(permission),
                })
                .await?;
            Ok(format!(
                "Done: orchestrator {:?}, run {}, goes on with this chat and has the threads. End \
                 your turn now, without another message.",
                made.orchestrator.name, made.run.id
            ))
        }
        "orchestrator_create" => {
            let CreateArgs { name, threads } = parse(arguments)?;
            let permission = mode(binding).await?;
            let made = plxd
                .call::<OrchestratorFromThreads>(OrchestratorFromThreadsParams {
                    id: ScopeId::generate(),
                    run_id: RunId::generate(),
                    name,
                    permission,
                    threads,
                    account: None,
                })
                .await?;
            Ok(format!(
                "Made orchestrator {:?}, run {}. It reads the threads and tells the user itself; \
                 link it as [{}](thread:{}).",
                made.orchestrator.name, made.run.id, made.orchestrator.name, made.run.id
            ))
        }
        "threads_adopt" => {
            let ThreadsArgs { threads } = parse(arguments)?;
            let done = plxd
                .call::<OrchestratorAdopt>(OrchestratorAdoptParams {
                    orchestrator: mine()?,
                    threads,
                    quiet: Some(true),
                })
                .await?;
            Ok(pretty(&done))
        }
        "threads_release" => {
            let ThreadsArgs { threads } = parse(arguments)?;
            let done = plxd
                .call::<OrchestratorRelease>(OrchestratorReleaseParams {
                    orchestrator: mine()?,
                    threads,
                    quiet: Some(true),
                })
                .await?;
            Ok(pretty(&done))
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

/// The mode an orchestrator the caller makes runs in, which is never more than the caller's own
/// (PLX-465): an orchestrator and its threads run in Auto or Bypass (0042), so a caller that asks
/// first can't make one. The user can, from the sidebar.
async fn mode(binding: &Binding) -> Result<OrchestratorPermission, String> {
    match find_run(&binding.plxd, binding.run).await?.permission {
        Some(AgentPermission::Bypass) => Ok(OrchestratorPermission::Bypass),
        Some(AgentPermission::Auto) => Ok(OrchestratorPermission::Auto),
        _ => Err(
            "an orchestrator and its threads run in Auto or Full access, which is more than this \
             thread's own access. Ask the user to switch this thread to Auto and tell you again, \
             or to drag one thread onto another in the sidebar."
                .to_owned(),
        ),
    }
}
