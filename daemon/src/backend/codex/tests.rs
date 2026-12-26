//! The Codex backend's helpers. A thread on `codex app-server` is tested in `app_server`.

use super::{CONFIG_DIR_ENV, classify, no_servers, write_images};
use crate::backend::event::FailureKind;
use crate::backend::process::Environment;
use crate::backend::{ImageMediaType, PromptImage};

#[test]
fn turn_failures_say_when_routing_should_fall_back() {
    for (message, kind) in [
        (
            "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header",
            FailureKind::NotSignedIn,
        ),
        (
            "Your access token could not be refreshed because your refresh token has expired. \
             Please log out and sign in again.",
            FailureKind::NotSignedIn,
        ),
        (
            "You’ve hit your usage limit. Try again later.",
            FailureKind::RateLimited,
        ),
        (
            "Quota exceeded. Check your plan and billing details.",
            FailureKind::RateLimited,
        ),
        ("rate limit exceeded: slow down", FailureKind::RateLimited),
        (
            "exceeded retry limit, last status: 429 Too Many Requests, request id: req_1",
            FailureKind::RateLimited,
        ),
        (
            "exceeded retry limit, last status: 500 Internal Server Error",
            FailureKind::VendorError,
        ),
        (
            "To use Codex with your ChatGPT plan, upgrade to Plus: \
             https://chatgpt.com/explore/plus.",
            FailureKind::VendorError,
        ),
        (
            "stream disconnected before completion: reset",
            FailureKind::VendorError,
        ),
    ] {
        assert_eq!(classify(message), kind, "{message}");
    }
}

#[test]
fn image_files_hold_the_decoded_bytes_in_a_private_folder() {
    let dir = tempfile::tempdir().unwrap();
    assert!(write_images(dir.path(), &[]).unwrap().is_none());
    let jpeg = PromptImage {
        media_type: ImageMediaType::Jpeg,
        data: "/9j/".into(),
    };
    let (folder, paths) = write_images(dir.path(), &[jpeg]).unwrap().unwrap();
    assert_eq!(paths, [folder.path().join("1.jpg")]);
    assert_eq!(std::fs::read(&paths[0]).unwrap(), b"\xff\xd8\xff");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(folder.path())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}

#[test]
fn a_hidden_call_turns_off_plugins_and_each_plainly_named_mcp_server() {
    let home = tempfile::tempdir().unwrap();
    let env: Environment = [(CONFIG_DIR_ENV, home.path())].into_iter().collect();
    let plugins = ["-c", "features.plugins=false"];
    assert_eq!(no_servers(&env), plugins, "no config.toml");

    let config = r#"
model = "gpt-6.1-terra"
developer_instructions = """
[mcp_servers.in_a_string]
"""

[mcp_servers.docs-2]
command = "docs"

[mcp_servers.docs-2.env]
TOKEN = "secret"

[mcp_servers.my_db] # mine
url = "http://127.0.0.1:1/mcp"

[mcp_servers."quoted"]
command = "a"

[mcp_servers."dotted.name"]
command = "b"

# [mcp_servers.commented_out]
"#;
    std::fs::write(home.path().join("config.toml"), config).unwrap();
    let servers = [
        "-c",
        "mcp_servers.docs-2.enabled=false",
        "-c",
        "mcp_servers.my_db.enabled=false",
    ];
    assert_eq!(no_servers(&env), [plugins.as_slice(), &servers].concat());
}

/// Without a `CODEX_HOME`, the CLI reads `.codex` in the home folder it's started with.
#[cfg(unix)]
#[test]
fn a_hidden_call_with_no_codex_home_reads_the_home_folders_config() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir(home.path().join(".codex")).unwrap();
    std::fs::write(
        home.path().join(".codex/config.toml"),
        "[mcp_servers.docs]\ncommand = \"docs\"\n",
    )
    .unwrap();
    let env: Environment = [("HOME", home.path())].into_iter().collect();
    assert_eq!(
        no_servers(&env),
        [
            "-c",
            "features.plugins=false",
            "-c",
            "mcp_servers.docs.enabled=false"
        ]
    );
}

/// A Codex that refuses the arguments answers without them, and a failed turn isn't run again.
#[cfg(unix)]
#[tokio::test]
async fn a_hidden_call_codex_exits_from_runs_once_more_without_the_server_arguments() {
    use super::CodexBackend;
    use crate::backend::process::Launcher;
    use crate::backend::{Backend as _, Overrides, namer};
    use crate::paths::DataDir;

    // The program is `sh`, which reads its first argument, `exec`, as a script in its folder.
    let refuses = r#"echo run >> runs
case "$*" in *features.plugins=false*) exit 1;; esac
printf '{"type":"item.completed","item":{"type":"agent_message","text":"%s"}}\n' "$(cat)""#;
    let fails = r#"echo run >> runs
echo '{"type":"turn.failed","error":{"message":"no"}}'"#;
    let answered = Ok(serde_json::json!({"text": "Hello."}));
    for (script, expected, runs) in [
        (refuses, answered, "run\nrun\n"),
        (fails, Err("no".to_owned()), "run\n"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("exec"), script).unwrap();
        let base: Environment = [("PATH", "/usr/bin:/bin")].into_iter().collect();
        let launcher = Launcher::new(DataDir::new(dir.path().join("data")).unwrap(), base);
        let backend = CodexBackend::new(launcher).with_overrides(Overrides {
            program: Some("/bin/sh".into()),
            home: Some(dir.path().to_owned()),
            ..Overrides::default()
        });
        let probe = backend.namer(dir.path(), "m", None).unwrap().unwrap();
        let limit = std::time::Duration::from_secs(10);
        let answer = namer::ask::<serde_json::Value>(probe, "Hello.", limit).await;
        assert_eq!(answer, expected);
        let ran = std::fs::read_to_string(dir.path().join("runs")).unwrap();
        assert_eq!(ran, runs);
    }
}
