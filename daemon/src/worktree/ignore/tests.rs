//! The user's ignore file against real repositories, on every OS: each test has its own home folder.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use parallax_protocol::RunId;
use tempfile::TempDir;

use super::KEPT;
use crate::backend::process::{Environment, Launcher};
use crate::paths::DataDir;
use crate::worktree::{CreatedWorktree, NULL_DEVICE, RunFolder, WorktreeManager};

/// What else says where the configuration of whoever runs the tests is.
const SCRUBBED: [&str; 2] = ["XDG_CONFIG_HOME", "APPDATA"];

/// Runs git with none of the configuration of whoever runs the tests, and returns its output.
fn git(folder: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(folder)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", NULL_DEVICE)
        .output()
        .expect("git should run");
    assert!(output.status.success(), "git {args:?}: {output:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// `path` as a git configuration file takes it.
fn slashes(path: &Path) -> String {
    path.display().to_string().replace('\\', "/")
}

/// A user with a home folder of their own, and a thread's worktree of their repository.
struct User {
    home: TempDir,
    repo: PathBuf,
    worktrees: WorktreeManager,
    thread: CreatedWorktree,
}

impl User {
    /// With these files in their home folder.
    async fn new(files: &[(&str, &str)]) -> Self {
        Self::with(files, |_, _| {}).await
    }

    /// Also with what `prepare` does to plxd's environment, given the home folder.
    async fn with(files: &[(&str, &str)], prepare: impl FnOnce(&Path, &mut Environment)) -> Self {
        let home = tempfile::tempdir().unwrap();
        for (name, text) in files {
            write(&home.path().join(name), text);
        }
        let repo = home.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "--initial-branch=main"]);
        for (name, value) in [
            ("user.name", "Test User"),
            ("user.email", "test@example.com"),
            // Git for Windows turns it on for the whole computer (PLX-2011).
            ("core.autocrlf", "false"),
        ] {
            git(&repo, &["config", name, value]);
        }
        write(&repo.join("README.md"), "hello\n");
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "init"]);

        let mut environment = Environment::inherited();
        for name in SCRUBBED.iter().chain(&super::CONFIG_FILES) {
            environment.remove(name);
        }
        environment.set("HOME", home.path());
        prepare(home.path(), &mut environment);
        let data = home.path().join("data");
        let launcher = Launcher::new(DataDir::new(&data).unwrap(), environment);
        let worktrees = WorktreeManager::new(launcher, &data);
        let thread = worktrees
            .create_named(&repo, RunId::generate(), None, None)
            .await
            .unwrap();
        Self {
            home,
            repo,
            worktrees,
            thread,
        }
    }

    fn folder(&self) -> RunFolder<'_> {
        RunFolder::Worktree {
            path: &self.thread.path,
            git_dir: &self.thread.git_dir,
        }
    }

    fn write(&self, name: &str, text: &str) {
        write(&self.thread.path.join(name), text);
    }

    fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.thread.path.join(name)).ok()
    }

    /// Ends a turn: commits the thread's work, and returns the files its branch has then.
    async fn turn(&self) -> Vec<String> {
        let (path, git_dir) = (&self.thread.path, &self.thread.git_dir);
        self.worktrees
            .commit_all(path, git_dir, &self.repo, "turn")
            .await
            .unwrap();
        self.files("HEAD")
    }

    fn files(&self, commit: &str) -> Vec<String> {
        let listed = git(&self.thread.path, &["ls-tree", "-r", "--name-only", commit]);
        listed.lines().map(str::to_owned).collect()
    }

    fn show(&self, object: &str) -> String {
        git(&self.thread.path, &["show", object])
    }

    /// Sets the user's own `core.excludesFile`.
    fn ignore_with(&self, file: &str) {
        let config = self.home.path().join(".gitconfig");
        let config = config.to_str().unwrap();
        git(
            self.home.path(),
            &["config", "--file", config, "core.excludesFile", file],
        );
    }

    /// The ignore file plxd passes in the thread's worktree.
    async fn ignore_file(&self) -> PathBuf {
        let found = self.worktrees.ignore_file(&self.thread.git_dir).await;
        found.unwrap().into()
    }

    /// Makes git's last answers too old to use.
    fn wait(&self) {
        for (asked, _) in self.worktrees.ignore_files.lock().unwrap().values_mut() {
            *asked = Instant::now().checked_sub(KEPT).unwrap();
        }
    }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Everything that says what a thread's work is leaves out a file the user's own ignore file
/// covers, wherever git finds that file, and takes it when nothing covers it.
#[tokio::test]
async fn a_file_the_user_ignores_everywhere_is_not_the_threads_work() {
    type Prepare = fn(&Path, &mut Environment);
    type Files = Vec<(&'static str, &'static str)>;
    let nothing: Prepare = |_, _| {};
    let ignore = (".config/git/ignore", ".env\n");
    let mut cases: Vec<(&str, Files, Prepare)> = vec![
        ("no ignore file", vec![], nothing),
        (
            "the global configuration",
            vec![
                (".gitconfig", "[core]\n\texcludesFile = ~/mine\n"),
                ("mine", ".env\n"),
            ],
            nothing,
        ),
        (
            "a file the global configuration includes",
            vec![
                (".gitconfig", "[include]\n\tpath = more\n"),
                ("more", "[core]\n\texcludesFile = ~/mine\n"),
                ("mine", ".env\n"),
            ],
            nothing,
        ),
        (
            "the system configuration",
            vec![("mine", ".env\n")],
            |home, environment| {
                let file = home.join("system");
                let mine = slashes(&home.join("mine"));
                write(&file, &format!("[core]\n\texcludesFile = \"{mine}\"\n"));
                environment.set("GIT_CONFIG_SYSTEM", file);
            },
        ),
        ("the default place", vec![ignore], nothing),
        (
            "the default place in XDG_CONFIG_HOME",
            vec![("config/git/ignore", ".env\n")],
            |home, environment| {
                environment.set("XDG_CONFIG_HOME", home.join("config"));
            },
        ),
    ];
    if cfg!(windows) {
        cases.push((
            "Git for Windows' own place",
            vec![("AppData/Git/ignore", ".env\n")],
            |home, environment| {
                environment.set("APPDATA", home.join("AppData"));
            },
        ));
    }
    for (case, files, prepare) in cases {
        let user = User::with(&files, prepare).await;
        let (folder, git) = (user.folder(), &user.worktrees);
        user.write(".env", "TOKEN=1\nTOKEN=2\n");
        user.write("work.txt", "work\n");
        let ours: &[&str] = if files.is_empty() {
            &[".env", "work.txt"]
        } else {
            &["work.txt"]
        };
        let lines = if files.is_empty() { 3 } else { 1 };
        let count = ours.len() as u64;
        let all: Vec<&str> = [ours, &["README.md"]].concat();
        let sorted = |mut names: Vec<String>| {
            names.sort_unstable_by_key(|name| all.iter().position(|one| one == name));
            names
        };

        let status = git.status(folder).await.unwrap();
        assert_eq!(
            (u64::from(status.changes), status.insertions),
            (count, lines),
            "{case}"
        );
        assert_eq!(sorted(git.files(folder).await.unwrap()), all, "{case}");
        let (diff, _) = git
            .review_uncommitted(folder, "refs/parallax/review/t", 1 << 20)
            .await
            .unwrap();
        assert_eq!(diff.contains("TOKEN"), files.is_empty(), "{case}: {diff}");
        let moving = git.packed_as(folder, &user.repo).await.unwrap();
        assert_eq!(sorted(user.files(&moving.tip)), all, "{case}");

        let reference = "refs/parallax/checkpoints/t/1";
        git.capture_checkpoint(folder, reference).await.unwrap();
        assert_eq!(sorted(user.files(reference)), all, "{case}");
        assert_eq!(sorted(user.turn().await), all, "{case}");
        let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
        let stat = git.diff_stat(path, git_dir, &user.thread.base).await;
        let stat = stat.unwrap();
        assert_eq!((stat.files, stat.insertions), (count, lines), "{case}");
        assert!(user.read(".env").is_some(), "{case}");
    }
}

/// Git's own order decides which ignore file counts, so a commit takes what `git status` shows the
/// user: a repository's setting wins over theirs, also when it's empty, and a worktree's own over
/// both. Nothing else of the user's configuration comes along: the filter here would stop the
/// commit.
#[tokio::test]
async fn a_repositorys_own_setting_wins_as_it_does_for_the_user() {
    let config = "[core]\n\texcludesFile = ~/mine\n\
                  [filter \"stop\"]\n\tclean = false\n\trequired = true\n\
                  [includeIf \"gitdir:worktrees/\"]\n\tpath = more\n";
    for (case, repository, worktree, more, committed) in [
        ("the user's", None, None, "", vec!["other", "theirs"]),
        (
            "the repository's",
            Some("~/theirs"),
            None,
            "",
            vec![".env", "other"],
        ),
        (
            "an empty one in the repository",
            Some(""),
            None,
            "",
            vec![".env", "other", "theirs"],
        ),
        (
            "the worktree's own",
            None,
            Some("~/theirs"),
            "",
            vec![".env", "other"],
        ),
        (
            "the worktree's own over the repository's",
            Some("~/theirs"),
            Some("~/other"),
            "",
            vec![".env", "theirs"],
        ),
        (
            "one the user has for some repositories",
            None,
            None,
            "[core]\n\texcludesFile = ~/other\n",
            vec![".env", "theirs"],
        ),
    ] {
        let user = User::new(&[
            (".gitconfig", config),
            ("more", more),
            ("mine", ".env\n"),
            ("theirs", "theirs\n"),
            ("other", "other\n"),
        ])
        .await;
        let path = &user.thread.path;
        if let Some(file) = repository {
            git(&user.repo, &["config", "core.excludesFile", file]);
        }
        if let Some(file) = worktree {
            git(&user.repo, &["config", "extensions.worktreeConfig", "true"]);
            git(path, &["config", "--worktree", "core.excludesFile", file]);
        }
        user.wait();
        for name in [".env", "other", "theirs"] {
            user.write(name, "text\n");
        }
        // As the user, in their own terminal.
        let mut shown = Command::new("git");
        shown.args(["ls-files", "--others", "--exclude-standard"]);
        shown.current_dir(path).env("HOME", user.home.path());
        for name in SCRUBBED.iter().chain(&super::CONFIG_FILES) {
            shown.env_remove(name);
        }
        let shown = shown.output().unwrap();
        let shown = String::from_utf8(shown.stdout).unwrap();
        assert_eq!(shown.lines().collect::<Vec<_>>(), committed, "{case}");

        let moving = user.worktrees.packed_as(user.folder(), &user.repo).await;
        let moving = user.files(&moving.unwrap().tip);
        user.write(".gitattributes", "* filter=stop\n");
        for files in [moving, user.turn().await] {
            let new = files.iter().map(String::as_str);
            let new = new.filter(|name| !["README.md", ".gitattributes"].contains(name));
            assert_eq!(new.collect::<Vec<_>>(), committed, "{case}");
        }
    }
}

/// The answer kept for one worktree is never used for another, which can have its own setting.
#[tokio::test]
async fn each_worktree_has_its_own_answer() {
    let user = User::new(&[(".gitconfig", "[core]\n\texcludesFile = ~/mine\n")]).await;
    let other = user
        .worktrees
        .create_named(&user.repo, RunId::generate(), None, None)
        .await
        .unwrap();
    git(&user.repo, &["config", "extensions.worktreeConfig", "true"]);
    let own = ["config", "--worktree", "core.excludesFile", "~/theirs"];
    git(&other.path, &own);
    assert_eq!(user.ignore_file().await, user.home.path().join("mine"));
    let found = user.worktrees.ignore_file(&other.git_dir).await.unwrap();
    assert_eq!(PathBuf::from(found), user.home.path().join("theirs"));
}

/// The path stays one argument, whatever is in it.
#[tokio::test]
async fn an_ignore_file_can_have_any_name() {
    let user = User::new(&[]).await;
    let name = if cfg!(windows) {
        "-c a=b 'c' $HOME %d% é"
    } else {
        "-c a=b 'c' $HOME %d% é \"\\\n--all"
    };
    let file = user.home.path().join(name);
    write(&file, ".env\n");
    user.ignore_with(file.to_str().unwrap());
    user.wait();
    assert_eq!(user.ignore_file().await, file);
    user.write(".env", "TOKEN=1\n");
    user.write("work.txt", "work\n");
    assert_eq!(user.turn().await, ["README.md", "work.txt"]);
}

/// Git's answer is kept for a moment, and asked for again after, so a change counts without a
/// restart. A configuration git can't read stops the commit, which could take a covered file.
#[tokio::test]
async fn a_change_to_the_users_configuration_is_noticed() {
    let user = User::new(&[("mine", ".env\n")]).await;
    let before = user.ignore_file().await;
    user.ignore_with("~/mine");
    assert_eq!(user.ignore_file().await, before);
    user.wait();
    assert_eq!(user.ignore_file().await, user.home.path().join("mine"));
    user.write(".env", "TOKEN=1\n");
    user.write("work.txt", "work\n");
    assert_eq!(user.turn().await, ["README.md", "work.txt"]);

    write(&user.home.path().join(".gitconfig"), "[core\n");
    user.wait();
    user.write("work.txt", "more\n");
    let head = git(&user.thread.path, &["rev-parse", "HEAD"]);
    let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
    let commit = user.worktrees.commit_all(path, git_dir, &user.repo, "turn");
    let error = commit.await.unwrap_err().to_string();
    assert!(error.contains(".gitconfig"), "{error}");
    assert_eq!(git(path, &["rev-parse", "HEAD"]), head);
}

/// A thread from before plxd knew the ignore file has files it covers in its commits and
/// checkpoints. They stay tracked, so edits to them are still committed. Going back to before one
/// was there takes it off the branch and leaves it on disk, as it leaves one that was never
/// committed. Going back to a checkpoint that has it puts it back.
#[tokio::test]
async fn a_file_committed_before_stays_tracked_and_a_restore_never_deletes_it() {
    let user = User::new(&[("mine", ".env\n")]).await;
    let (folder, git) = (user.folder(), &user.worktrees);
    let at = |turn: u32| format!("refs/parallax/checkpoints/t/{turn}");
    git.capture_checkpoint(folder, &at(0)).await.unwrap();
    user.write(".env", "first\n");
    user.write("made/work.txt", "work\n");
    let all = [".env", "README.md", "made/work.txt"];
    assert_eq!(user.turn().await, all);
    git.capture_checkpoint(folder, &at(1)).await.unwrap();

    user.ignore_with("~/mine");
    user.wait();
    user.write(".env", "second\n");
    assert_eq!(git.status(folder).await.unwrap().changes, 1);
    assert_eq!(user.turn().await, all);
    assert_eq!(user.show("HEAD:.env"), "second");

    user.write("made/.env", "never committed\n");
    git.restore_checkpoint(folder, &at(0)).await.unwrap();
    assert_eq!(user.read(".env").as_deref(), Some("second\n"));
    assert_eq!(user.read("made/.env").as_deref(), Some("never committed\n"));
    assert_eq!(user.read("made/work.txt"), None);
    assert_eq!(user.turn().await, ["README.md"]);

    git.restore_checkpoint(folder, &at(1)).await.unwrap();
    assert_eq!(user.read(".env").as_deref(), Some("first\n"));
    assert_eq!(user.read("made/.env").as_deref(), Some("never committed\n"));
    assert_eq!(user.turn().await, all);
}

/// Git merges over an ignored file without a word, so a merge that would is refused.
#[tokio::test]
async fn a_merge_never_writes_over_a_file_the_user_ignores() {
    let user = User::new(&[(".config/git/ignore", ".env\n")]).await;
    write(&user.repo.join(".env"), "theirs\n");
    git(&user.repo, &["add", "--force", ".env"]);
    git(&user.repo, &["commit", "-q", "-m", "their .env"]);
    let tip = git(&user.repo, &["rev-parse", "HEAD"]);
    user.write(".env", "mine\n");
    user.write("work.txt", "work\n");
    user.turn().await;

    let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
    let merge = async || user.worktrees.start_merge(path, git_dir, &tip).await;
    let error = merge().await.unwrap_err().to_string();
    assert!(error.contains(".env; move them"), "{error}");
    assert_eq!(user.read(".env").as_deref(), Some("mine\n"));
    std::fs::remove_file(path.join(".env")).unwrap();
    merge().await.unwrap();
    assert_eq!(user.read(".env").as_deref(), Some("theirs\n"));
}

/// Without a home folder there is no default place, which is no failure. On Windows git finds one
/// itself.
#[cfg(unix)]
#[tokio::test]
async fn an_unset_home_has_no_ignore_file() {
    let user = User::with(&[], |_, environment| {
        environment.remove("HOME");
    })
    .await;
    assert_eq!(user.ignore_file().await, PathBuf::new());
}
