//! Detection against a fake `claude` or `codex`, so every test spawns a real process through the
//! supervisor. No test runs a real vendor CLI, and every fixture's
//! output is synthetic (invented for these tests), not captured from a real CLI; see #124.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tempfile::TempDir;

use super::CliDetector;
use crate::backend::process::{Environment, Launcher};
use crate::keystore::MemoryKeyStore;
use crate::paths::DataDir;
use crate::providers::Providers;
use crate::routing::BackendRegistry;
use parallax_protocol::{AuthKind, CliKind, DetectedCli};

const FAKE_CLAUDE: &str = include_str!("fixtures/fake-claude.sh");

/// A `codex` signed in to a Plus plan. It logs what it's asked in `asked`, and `--version` prints
/// `version`, both files beside it.
const FAKE_CODEX: &str = r#"#!/bin/sh
cd "${0%/*}" || exit 2
echo "$*" >> asked
case "$*" in
  --version) cat version ;;
  app-server)
    while read -r line; do
      case "$line" in
        *account/read*) echo '{"id":1,"result":{"account":{"planType":"plus"}}}' ;;
      esac
    done ;;
esac
"#;

/// A sandbox with a `bin` folder on `PATH`, so tests can install whichever fake CLIs a scenario
/// needs and leave the rest absent (which detection reports as `installed: false`).
struct Fixture {
    dir: TempDir,
    bin: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        fs::create_dir(&bin).unwrap();
        Self { dir, bin }
    }

    fn root(&self) -> PathBuf {
        self.dir.path().canonicalize().unwrap()
    }

    fn install(&self, name: &str, script: &str) {
        let program = self.bin.join(name);
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn env(&self) -> Environment {
        let mut env = Environment::empty();
        env.set("PATH", format!("{}:/bin:/usr/bin", self.bin.display()));
        env
    }

    fn launcher(&self, env: Environment) -> Launcher {
        Launcher::new(DataDir::new(self.root().join("data")).unwrap(), env)
    }
}

async fn detect(fixture: &Fixture, env: Environment) -> Vec<DetectedCli> {
    let detector = CliDetector::new(fixture.launcher(env), Duration::from_secs(2));
    detector.refresh().await.clis
}

fn find(clis: &[DetectedCli], cli: CliKind) -> &DetectedCli {
    clis.iter().find(|detected| detected.cli == cli).unwrap()
}

#[tokio::test]
async fn an_installed_and_signed_in_cli_reports_its_plan_and_version() {
    let fixture = Fixture::new();
    fixture.install("claude", FAKE_CLAUDE);
    let mut env = fixture.env();
    env.set(
        "FAKE_CLI_STDOUT",
        r#"{"loggedIn":true,"authType":"subscription","subscriptionType":"max","version":"2.1.281"}"#,
    );
    let clis = detect(&fixture, env).await;
    let claude = find(&clis, CliKind::Claude);
    assert!(claude.installed, "{claude:?}");
    assert!(
        claude.path.as_ref().unwrap().ends_with("/bin/claude"),
        "{claude:?}"
    );
    assert_eq!(claude.version.as_deref(), Some("2.1.281"));
    assert_eq!(claude.signed_in, Some(true));
    assert_eq!(claude.auth_kind, Some(AuthKind::Subscription));
    assert_eq!(claude.plan.as_deref(), Some("max"));
    assert_eq!(claude.note, None);
}

#[tokio::test]
async fn a_status_command_that_never_answers_times_out_without_a_signed_in_state() {
    let fixture = Fixture::new();
    fixture.install("claude", FAKE_CLAUDE);
    let mut env = fixture.env();
    env.set("FAKE_CLI_SLEEP", "30");
    let detector = CliDetector::new(fixture.launcher(env), Duration::from_millis(200));
    let started = std::time::Instant::now();
    let clis = detector.refresh().await.clis;
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "the timeout should cut this short"
    );
    let claude = find(&clis, CliKind::Claude);
    assert!(claude.installed);
    assert_eq!(claude.signed_in, None);
    assert!(
        claude
            .note
            .as_deref()
            .is_some_and(|note| note.contains("timed out")),
        "{claude:?}"
    );
}

#[tokio::test]
async fn reading_one_cli_asks_only_its_version_and_keeps_its_sign_in_and_plan() {
    let fixture = Fixture::new();
    fixture.install("codex", FAKE_CODEX);
    let asked = fixture.bin.join("asked");
    let version = fixture.bin.join("version");
    let detector = CliDetector::new(fixture.launcher(fixture.env()), Duration::from_secs(10));

    fs::write(&version, "codex-cli 0.160.0\n").unwrap();
    let clis = detector.refresh().await.clis;
    let full = find(&clis, CliKind::Codex);
    assert_eq!(full.signed_in, Some(true), "{full:?}");
    assert_eq!(full.plan.as_deref(), Some("plus"), "{full:?}");

    fs::write(&version, "codex-cli 0.161.0\n").unwrap();
    fs::remove_file(&asked).unwrap();
    let one = detector.locate_one(CliKind::Codex).await;
    assert_eq!(fs::read_to_string(&asked).unwrap(), "--version\n");
    assert_eq!(one.path, full.path);
    assert_eq!(one.version.as_deref(), Some("0.161.0"));

    let kept = DetectedCli {
        version: one.version,
        ..full.clone()
    };
    assert_eq!(find(&detector.list().await.clis, CliKind::Codex), &kept);
}

/// Someone who signs in and refreshes the providers isn't asked to sign in again: the account
/// chooser reads `accounts/list`, which may still hold the check from before.
#[tokio::test]
async fn refreshing_the_providers_updates_the_sign_in_accounts_list_serves() {
    let fixture = Fixture::new();
    fixture.install("claude", "#!/bin/sh\ncat \"${0%/*}/status\"\n");
    let status = fixture.bin.join("status");
    let mut env = fixture.env();
    // Listing Claude would otherwise install its Agent SDK with npm, where the host has one.
    env.set(crate::backend::claude::sdk::OVERRIDE_ENV, "unused");
    let launcher = fixture.launcher(env);
    let detector = CliDetector::new(launcher.clone(), Duration::from_secs(10));
    fs::write(
        fixture.root().join("providers.json"),
        r#"[{"id":"claude","kind":"claude","name":"Claude Code","enabled":true}]"#,
    )
    .unwrap();
    let providers = Providers::load(
        &fixture.root(),
        Arc::new(MemoryKeyStore::new()),
        &launcher,
        &BackendRegistry::new(),
    );

    fs::write(&status, r#"{"loggedIn":false}"#).unwrap();
    let before = detector.refresh().await.clis;
    assert_eq!(find(&before, CliKind::Claude).signed_in, Some(false));

    fs::write(&status, r#"{"loggedIn":true}"#).unwrap();
    providers.list(&detector, true).await;
    let after = detector.list().await.clis;
    assert_eq!(find(&after, CliKind::Claude).signed_in, Some(true));
}
