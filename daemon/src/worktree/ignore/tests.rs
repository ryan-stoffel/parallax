//! The user's ignore file against real repositories, on every OS: each test has its own home folder.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use parallax_protocol::RunId;
use tempfile::TempDir;

use super::{KEPT, MOST_LEFT_OUT};
use crate::backend::process::{Environment, Launcher};
use crate::paths::DataDir;
use crate::worktree::{CreatedWorktree, NULL_DEVICE, RunFolder, WorktreeManager};

/// What else says where the configuration of whoever runs the tests is.
const SCRUBBED: [&str; 2] = ["XDG_CONFIG_HOME", "APPDATA"];

/// Runs git with none of the configuration of whoever runs the tests, and returns its output.
fn git(folder: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        // Else git takes the one in the default place.
        .args(["-c", "core.excludesFile="])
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

/// A user with a home folder of their own, and a thread's worktree of their repository. The
/// computer's own git configuration isn't read, unless the environment asks for it.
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
        environment.set("GIT_CONFIG_NOSYSTEM", "1");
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

    /// Every file in the worktree, but git's own.
    fn on_disk(&self) -> Vec<String> {
        fn walk(folder: &Path, inside: &str, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(folder).unwrap() {
                let entry = entry.unwrap();
                let name = format!("{inside}{}", entry.file_name().into_string().unwrap());
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), &format!("{name}/"), found);
                } else if name != ".git" {
                    found.push(name);
                }
            }
        }
        let mut found = Vec::new();
        walk(&self.thread.path, "", &mut found);
        found.sort();
        found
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

    /// Ends a turn whose commit fails, and returns why.
    async fn failed_turn(&self) -> String {
        let (path, git_dir) = (&self.thread.path, &self.thread.git_dir);
        let head = git(path, &["rev-parse", "HEAD"]);
        let commit = self
            .worktrees
            .commit_all(path, git_dir, &self.repo, "turn")
            .await;
        assert_eq!(git(path, &["rev-parse", "HEAD"]), head);
        commit.unwrap_err().to_string()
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
        let (path, git_dir) = (&self.thread.path, &self.thread.git_dir);
        let found = self.worktrees.ignore_file(path, git_dir).await;
        found.unwrap().into()
    }

    /// Takes the checkpoint a revert goes back to.
    async fn checkpoint(&self) {
        let taken = self.worktrees.capture_checkpoint(self.folder(), CHECKPOINT);
        taken.await.unwrap();
    }

    async fn revert(&self) -> Result<(), String> {
        let reverted = self.worktrees.restore_checkpoint(self.folder(), CHECKPOINT);
        reverted.await.map_err(|error| error.to_string())
    }

    /// Reverts a turn that wrote `rules` in `.gitignore`, and `files`.
    async fn revert_past(&self, rules: &str, files: &[&str]) -> Result<(), String> {
        self.checkpoint().await;
        self.write(".gitignore", rules);
        for name in files {
            self.write(name, "mine\n");
        }
        self.turn().await;
        self.revert().await
    }

    fn remove(&self, name: &str) {
        let path = self.thread.path.join(name);
        if path.is_dir() {
            std::fs::remove_dir_all(path).unwrap();
        } else {
            std::fs::remove_file(path).unwrap();
        }
    }

    /// Whether the disk takes `.ENV` for `.env`.
    fn any_case(&self) -> bool {
        self.thread.path.join(".GIT").exists()
    }

    /// Makes git's last answers too old to use.
    fn wait(&self) {
        for (asked, _) in self.worktrees.ignore_files.lock().unwrap().values_mut() {
            *asked = Instant::now().checked_sub(KEPT).unwrap();
        }
    }
}

const CHECKPOINT: &str = "refs/parallax/checkpoints/t/1";

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The files anywhere in `folder` that hold `text`, not through links.
pub(in crate::worktree) fn files_with(folder: &Path, text: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder).unwrap() {
        let entry = entry.unwrap();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            found.extend(files_with(&entry.path(), text));
        } else if kind.is_file()
            && String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap()).contains(text)
        {
            found.push(entry.path());
        }
    }
    found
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
                environment.remove("GIT_CONFIG_NOSYSTEM");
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
        shown.env("GIT_CONFIG_NOSYSTEM", "1");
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
    let found = user.worktrees.ignore_file(&other.path, &other.git_dir);
    let found = found.await.unwrap();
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
    let error = user.failed_turn().await;
    assert!(error.contains(".gitconfig"), "{error}");
}

/// Git only warns about an ignore file it can't read, and takes the files it covers.
#[cfg(unix)]
#[tokio::test]
async fn an_ignore_file_that_cant_be_read_stops_the_commit() {
    use std::os::unix::fs::PermissionsExt as _;
    let user = User::new(&[("mine", ".env\n")]).await;
    user.ignore_with("~/mine");
    user.wait();
    let mine = user.home.path().join("mine");
    std::fs::set_permissions(&mine, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&mine).is_ok() {
        return; // As root, everything can be read.
    }
    user.write(".env", "TOKEN=1\n");
    let error = user.failed_turn().await;
    assert!(
        error.contains("could not read your git ignore file"),
        "{error}"
    );
    assert!(error.contains(mine.to_str().unwrap()), "{error}");
}

/// A thread from before plxd knew the ignore file has files it covers in its commits and
/// checkpoints. They stay tracked, so edits to them are still committed. Going back to before one
/// was there takes it off the branch and leaves it on disk, as it leaves one that was never
/// committed. Going back to a checkpoint that has another version is refused while it's there.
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

    let error = git.restore_checkpoint(folder, &at(1)).await.unwrap_err();
    assert!(error.to_string().contains("files: .env. Move"), "{error}");
    assert_eq!(user.read(".env").as_deref(), Some("second\n"));
    assert_eq!(user.turn().await, ["README.md"]);
    std::fs::remove_file(user.thread.path.join(".env")).unwrap();
    git.restore_checkpoint(folder, &at(1)).await.unwrap();
    assert_eq!(user.read(".env").as_deref(), Some("first\n"));
    assert_eq!(user.read("made/.env").as_deref(), Some("never committed\n"));
    assert_eq!(user.turn().await, all);
}

/// A revert to try: its name, the checkpoint's files, what the turn writes, what it deletes, what is
/// left on disk besides the checkpoint's files, and what a later turn adds.
type Revert = (
    &'static str,
    &'static [(&'static str, &'static str)],
    &'static [(&'static str, &'static str)],
    &'static [&'static str],
    &'static [&'static str],
    &'static [&'static str],
);
/// Reverts of a turn that added, changed, or deleted a `.gitignore`.
const REVERTS: [Revert; 5] = [
    (
        "added at the top, with others in folders it covers",
        &[],
        &[
            (".gitignore", "web/\n.env\n*.log\n"),
            (".env", "TOKEN=1\n"),
            ("logs/a.log", "log\n"),
            ("web/.gitignore", "inner\n"),
            ("web/a.js", "text\n"),
            ("web/inner", "text\n"),
            ("web/deep/.gitignore", "inner\n"),
            ("web/deep/inner", "text\n"),
        ],
        &[],
        &[
            ".env",
            "logs/a.log",
            "web/.gitignore",
            "web/a.js",
            "web/deep/.gitignore",
            "web/deep/inner",
            "web/inner",
        ],
        &["logs/readme.txt"],
    ),
    (
        "added in a folder",
        &[],
        &[
            ("web/.gitignore", "node_modules/\n.env\n"),
            ("web/a.js", "text\n"),
            ("web/node_modules/x.js", "text\n"),
            ("web/.env", "TOKEN=1\n"),
        ],
        &[],
        &["web/.env", "web/node_modules/x.js"],
        &["web/a.js"],
    ),
    (
        "changed",
        &[(".gitignore", "*.log\n")],
        &[
            (".gitignore", "*.log\n.env\nbuild/\n"),
            (".env", "TOKEN=1\n"),
            ("a.log", "log\n"),
            ("build/out", "text\n"),
        ],
        &[],
        &[".env", "a.log", "build/out"],
        &["builder"],
    ),
    (
        "changed, with a `!` rule added in a folder",
        &[(".gitignore", "*.log\n"), ("web/deep/a.js", "a\n")],
        &[
            (".gitignore", "*.log\ndeep/\n"),
            ("web/.gitignore", "!.env\n"),
            ("web/deep/.env", "TOKEN=1\n"),
        ],
        &[],
        &["web/deep/.env"],
        &["web/deep/b.js"],
    ),
    (
        "deleted",
        &[(".gitignore", ".env\n")],
        &[(".env", "TOKEN=1\n")],
        &[".gitignore"],
        &[".env"],
        &["b.txt"],
    ),
];

/// Going back to before a turn that added, changed, or deleted a `.gitignore` leaves every file on
/// disk that git ignored before it, and no commit after it takes one.
#[tokio::test]
async fn going_back_past_a_gitignore_neither_commits_nor_deletes_what_it_covered() {
    let sorted = |names: &[&[&str]]| {
        let mut names: Vec<String> = names.concat().into_iter().map(str::to_owned).collect();
        names.sort();
        names
    };
    for (case, before, turn, deleted, kept, later) in REVERTS {
        let user = User::new(&[]).await;
        let (folder, git) = (user.folder(), &user.worktrees);
        for (name, text) in before {
            user.write(name, text);
        }
        let start = user.turn().await;
        let start: Vec<&str> = start.iter().map(String::as_str).collect();
        let reference = "refs/parallax/checkpoints/t/1";
        git.capture_checkpoint(folder, reference).await.unwrap();
        for (name, text) in turn.iter().chain(&[("work.txt", "work\n")]) {
            user.write(name, text);
        }
        for name in deleted {
            std::fs::remove_file(user.thread.path.join(name)).unwrap();
        }
        user.turn().await;

        // Again, as when the first one was cut short.
        for _ in 0..2 {
            git.restore_checkpoint(folder, reference).await.unwrap();
            assert_eq!(user.on_disk(), sorted(&[&start, kept]), "{case}");
        }
        assert_eq!(user.turn().await, start, "{case}");
        for name in later {
            user.write(name, "later\n");
        }
        let files = sorted(&[&start, later]);
        git.capture_checkpoint(folder, reference).await.unwrap();
        assert_eq!(user.files(reference), files, "{case}");
        assert_eq!(user.turn().await, files, "{case}");
    }
}

/// What a revert left out is those files and no others, whatever is in their names, and a file a
/// rule still covers follows that rule.
#[tokio::test]
async fn a_revert_leaves_out_only_what_no_rule_covers_any_more() {
    let mut odd = vec!["odd [1]!", "odd#", "odd\u{fffd}"];
    let mut others = vec!["odd 1!", "odd-", "oddities"];
    if cfg!(unix) {
        odd.extend(["odd*", "odd?\\", "odd\nline", "odd/\n", "odd\r"]);
        others.extend(["odd-line", "odd/file"]);
    }
    others.sort_unstable();
    let user = User::new(&[]).await;
    user.write(".gitignore", "*.log\n");
    user.turn().await;
    let files = [&odd[..], &["a.log"]].concat();
    user.revert_past("*.log\nodd*\nodd/*\n!odd/\n", &files)
        .await
        .unwrap();
    for name in files {
        assert!(user.read(name).is_some(), "{name}");
    }
    for name in &others {
        user.write(name, "later\n");
    }
    let mut files = [&[".gitignore", "README.md"], &others[..]].concat();
    assert_eq!(user.turn().await, files);
    user.write(".gitignore", "");
    files.insert(2, "a.log");
    assert_eq!(user.turn().await, files);
}

/// A `!` rule wins over what is left out, so a revert that would let one put an ignored file into
/// the thread's work is refused, unless the checkpoint has the file or the rule is only the user's.
#[tokio::test]
async fn a_revert_that_would_commit_an_ignored_file_is_refused() {
    type Case = (
        &'static str,
        &'static [(&'static str, &'static str)],
        &'static [(&'static str, &'static str)],
        &'static str,
        Option<&'static str>,
    );
    let cases: [Case; 5] = [
        (
            "a file",
            &[(".gitignore", "*\n!*/\n!web/**\n!.gitignore\n!README.md\n")],
            &[("web/.gitignore", ".env\n")],
            "web/.env",
            Some("web/.env"),
        ),
        (
            "a folder",
            &[(".gitignore", "*.o\n!out/\n")],
            &[(".gitignore", "out/\n")],
            "out/a.txt",
            Some("out/"),
        ),
        (
            "by a .gitignore that stays",
            &[("web/a.js", "a\n")],
            &[(".gitignore", "web/\n"), ("web/.gitignore", "!.env\n")],
            "web/.env",
            Some("web/.env"),
        ),
        (
            "one the checkpoint has",
            &[(".gitignore", "!.env\n"), (".env", "mine\n")],
            &[(".gitignore", ".env\n")],
            ".env",
            None,
        ),
        (
            "only by the user's own rules",
            &[],
            &[(".gitignore", "user\n")],
            "user",
            None,
        ),
    ];
    for (case, before, turn, ignored, lost) in cases {
        let user = User::new(&[(".config/git/ignore", "!user\n")]).await;
        for (name, text) in before {
            user.write(name, text);
        }
        let start = user.turn().await;
        user.checkpoint().await;
        for (name, text) in turn {
            user.write(name, text);
        }
        user.write(ignored, "mine\n");
        let after = user.turn().await;
        let disk = user.on_disk();
        let reverted = user.revert().await;
        assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{case}");
        if let Some(lost) = lost {
            let error = reverted.unwrap_err();
            assert!(
                error.contains(&format!("there: {lost}. Move")),
                "{case}: {error}"
            );
            assert_eq!((user.on_disk(), user.turn().await), (disk, after), "{case}");
            user.remove(ignored.split('/').next().unwrap());
            user.revert().await.unwrap();
        } else {
            reverted.unwrap();
        }
        assert_eq!(user.turn().await, start, "{case}");
    }
}

/// What is left out is so until it is gone when a turn ends. Work made there later is the thread's.
#[tokio::test]
async fn a_path_that_is_gone_is_left_out_no_more() {
    let user = User::new(&[]).await;
    let files = ["build/out", "still/out", ".env"];
    user.revert_past("build/\nstill/\n.env\n", &files)
        .await
        .unwrap();
    for name in ["build", ".env"] {
        user.remove(name);
    }
    // Back before the turn ends.
    user.write(".env", "saved again\n");
    assert_eq!(user.turn().await, ["README.md"]);
    for name in ["build/config.js", "still/config.js"] {
        user.write(name, "work\n");
    }
    assert_eq!(user.turn().await, ["README.md", "build/config.js"]);
}

/// Each call matches every path against every rule, so there is a limit to how many.
#[tokio::test]
async fn a_revert_that_would_leave_out_too_many_is_refused() {
    let user = User::new(&[]).await;
    let names: Vec<String> = (0..=MOST_LEFT_OUT).map(|n| format!("{n}.log")).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let error = user.revert_past("*.log\n", &names).await.unwrap_err();
    let why = format!("for {} files and folders", MOST_LEFT_OUT + 1);
    assert!(error.contains(&why), "{error}");
    assert_eq!(user.turn().await, [".gitignore", "README.md"]);
    user.remove(names[0]);
    user.revert().await.unwrap();
    assert_eq!(user.turn().await, ["README.md"]);
    assert_eq!(user.on_disk().len(), 1 + MOST_LEFT_OUT);
}

/// On a disk that ignores case, a revert and a merge see that `.ENV` is the ignored `.env`.
#[tokio::test]
async fn a_name_that_differs_only_in_case_is_the_same_file() {
    for (tracked, ignored, lost) in [
        (".ENV", ".env", ".env"),
        ("BUILD", "build/x", "build/"),
        ("Build/X", "build/x", "Build/X"),
        ("OUT", "out/a.log", "out/a.log"),
    ] {
        let user = User::new(&[]).await;
        if !user.any_case() {
            return;
        }
        let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
        let top = tracked.split('/').next().unwrap();
        user.write(tracked, "tracked\n");
        user.turn().await;
        user.checkpoint().await;
        let tip = git(path, &["rev-parse", "HEAD"]);
        git(path, &["reset", "-q", "--hard", &user.thread.base]);
        user.write(".gitignore", ".env\nbuild/\n*.log\n");
        user.turn().await;
        user.write(ignored, "mine\n");

        let merged = user.worktrees.start_merge(path, git_dir, &tip).await;
        assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{top}");
        let error = merged.unwrap_err().to_string();
        assert!(error.contains(&format!("merge: {lost}; move")), "{error}");
        let reverted = user.revert().await;
        assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{top}");
        let error = reverted.unwrap_err();
        assert!(error.contains(&format!("files: {lost}. Move")), "{error}");

        user.remove(ignored.split('/').next().unwrap());
        user.revert().await.unwrap();
        assert_eq!(user.on_disk(), {
            let mut files = ["README.md", tracked];
            files.sort_unstable();
            files
        });
    }
}

/// A name that isn't UTF-8, which only Linux has here, is one file like any other.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_name_that_isnt_utf8_is_neither_lost_nor_committed() {
    use std::os::unix::ffi::OsStrExt as _;
    let name = std::ffi::OsStr::from_bytes(b"caf\xe9");
    let user = User::new(&[]).await;
    let file = user.thread.path.join(name);
    user.checkpoint().await;
    user.write(".gitignore", "caf*\n");
    std::fs::write(&file, "mine\n").unwrap();
    user.turn().await;
    user.revert().await.unwrap();
    assert!(file.exists());
    user.write("cafe", "later\n");
    assert_eq!(user.turn().await, ["README.md", "cafe"]);

    let user = User::new(&[]).await;
    let file = user.thread.path.join(name);
    std::fs::write(&file, "tracked\n").unwrap();
    user.turn().await;
    user.checkpoint().await;
    std::fs::remove_file(&file).unwrap();
    user.write(".gitignore", "caf*\n");
    user.turn().await;
    std::fs::write(&file, "mine\n").unwrap();
    user.revert().await.unwrap_err();
    assert_eq!(std::fs::read(&file).unwrap(), b"mine\n");
}

/// Cleanup takes a worktree's left-out files with it, as it takes ignored ones, and still nothing
/// else that isn't committed. A worktree put back has nothing left out.
#[tokio::test]
async fn left_out_files_go_with_their_worktree() {
    let user = User::new(&[]).await;
    let (path, git) = (&user.thread.path, &user.worktrees);
    user.revert_past(".env\nbuild/\n", &[".env", "build/out"])
        .await
        .unwrap();
    user.turn().await;
    let list = git.left_out_folder(path).unwrap();
    assert!(list.exists());
    let remove = async || {
        git.remove_keeping_branch(&user.repo, user.folder(), false)
            .await
    };
    user.write("work.txt", "work\n");
    remove().await.unwrap_err();
    assert_eq!(
        user.on_disk(),
        [".env", "README.md", "build/out", "work.txt"]
    );
    user.remove("work.txt");
    remove().await.unwrap();
    assert!(!path.exists() && !list.exists());

    git.restore(&user.repo, path, &user.thread.branch)
        .await
        .unwrap();
    user.write("build/config.js", "work\n");
    assert_eq!(user.turn().await, ["README.md", "build/config.js"]);
}

/// The list is for a thread's own worktree, and nothing there or in a Git folder has a copy.
#[tokio::test]
async fn what_is_left_out_is_kept_outside_the_worktree_and_the_repository() {
    let user = User::new(&[(".config/git/ignore", "marker\n")]).await;
    user.revert_past(".env\n", &[".env"]).await.unwrap();
    user.turn().await;
    let path = &user.thread.path;
    for other in [path.join("sub"), path.join("sub/deep"), user.repo.clone()] {
        assert_eq!(user.worktrees.left_out_folder(&other), None);
    }
    let data = user.home.path().join("data");
    assert_eq!(files_with(&data, "marker"), [user.ignore_file().await]);
    assert_eq!(files_with(&user.repo, "marker"), Vec::<PathBuf>::new());
}

/// Neither the list nor a file the worktree itself has is read through a link when they are put
/// together.
#[cfg(unix)]
#[tokio::test]
async fn no_link_is_followed_into_what_is_left_out() {
    use std::os::unix::fs::symlink;
    let user = User::new(&[("other", "marker\n")]).await;
    let other = user.home.path().join("other");
    user.ignore_with("mine");
    user.wait();
    user.revert_past(".env\nmine\n", &[".env", "mine"])
        .await
        .unwrap();
    assert_eq!(user.turn().await, ["README.md"]);
    let list = user.worktrees.left_out_folder(&user.thread.path).unwrap();
    for file in [user.thread.path.join("mine"), list.join(super::PATHS)] {
        let text = std::fs::read(&file).unwrap();
        std::fs::remove_file(&file).unwrap();
        symlink(&other, &file).unwrap();
        let error = user.failed_turn().await;
        assert!(error.contains(file.to_str().unwrap()), "{error}");
        assert_eq!(files_with(&list, "marker"), Vec::<PathBuf>::new());
        std::fs::remove_file(&file).unwrap();
        std::fs::write(&file, text).unwrap();
    }
    assert_eq!(user.turn().await, ["README.md"]);
}

/// A restore never writes over a file git ignores, nor over a folder that holds one.
#[tokio::test]
async fn a_restore_that_would_lose_an_ignored_file_is_refused() {
    for (case, tracked, ignored, lost) in [
        ("a file over a folder", "out", "out/a.log", "out/a.log"),
        (
            "a file over an ignored folder",
            "build",
            "build/x",
            "build/",
        ),
        ("a folder over a file", "build/x", "build", "build"),
        ("another version", "a.txt", "a.txt", "a.txt"),
    ] {
        let user = User::new(&[]).await;
        let (folder, git) = (user.folder(), &user.worktrees);
        user.write(tracked, "tracked\n");
        user.turn().await;
        let reference = "refs/parallax/checkpoints/t/1";
        git.capture_checkpoint(folder, reference).await.unwrap();
        let top = |name: &str| user.thread.path.join(name.split('/').next().unwrap());
        let remove = |path: PathBuf| {
            if path.is_dir() {
                std::fs::remove_dir_all(path).unwrap();
            } else {
                std::fs::remove_file(path).unwrap();
            }
        };
        remove(top(tracked));
        user.write(".gitignore", "*.log\nbuild\na.txt\n");
        user.turn().await;
        user.write(ignored, "mine\n");
        let disk = user.on_disk();

        let restored = git.restore_checkpoint(folder, reference).await;
        assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{case}");
        let error = restored.unwrap_err().to_string();
        assert!(
            error.contains(&format!("files: {lost}. Move")),
            "{case}: {error}"
        );
        assert_eq!(user.on_disk(), disk, "{case}");
        assert_eq!(user.turn().await, [".gitignore", "README.md"], "{case}");

        remove(top(ignored));
        git.restore_checkpoint(folder, reference).await.unwrap();
        assert_eq!(user.on_disk(), ["README.md", tracked], "{case}");
    }
}

/// Git merges over an ignored file without a word, so a merge that would lose one is refused, and
/// one that wouldn't isn't.
#[tokio::test]
async fn a_merge_never_loses_a_file_the_user_ignores() {
    /// A case: its name, what the tip writes, the ignored file in the worktree, and what the merge
    /// would lose.
    type Case = (
        &'static str,
        &'static str,
        &'static str,
        Option<&'static str>,
    );
    let cases: [Case; 6] = [
        ("one the tip adds", "b.log", "b.log", Some("b.log")),
        (
            "a file over a folder",
            "out",
            "out/a.log",
            Some("out/a.log"),
        ),
        ("a folder over a file", "x.log/keep", "x.log", Some("x.log")),
        (
            "one the tip adds to a folder the thread renamed",
            "old/x.log",
            "new/x.log",
            Some("new/x.log"),
        ),
        (
            "one the thread took off its branch, changed at the tip",
            ".env",
            ".env",
            Some(".env"),
        ),
        (
            "one the thread took off its branch, the same at the tip",
            "tip.txt",
            ".env",
            None,
        ),
    ];
    for (case, theirs, ignored, lost) in cases {
        let user = User::new(&[(".config/git/ignore", ".env\n*.log\n")]).await;
        let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
        let commit = |folder: &Path| {
            git(folder, &["add", "--force", "-A"]);
            git(folder, &["commit", "-q", "-m", case]);
            git(folder, &["rev-parse", "HEAD"])
        };
        let taken_off = ignored == ".env";
        if taken_off {
            write(&user.repo.join(ignored), "base\n");
        }
        for name in ["a", "b", "c"] {
            write(&user.repo.join("old").join(name), &format!("{name}\n"));
        }
        let base = commit(&user.repo);
        git(path, &["merge", "-q", "--ff-only", &base]);
        write(&user.repo.join(theirs), "theirs\n");
        let tip = commit(&user.repo);

        if taken_off {
            git(path, &["rm", "-q", "--cached", ignored]);
        }
        git(path, &["mv", "old", "new"]);
        user.turn().await;
        user.write(ignored, "mine\n");
        let disk = user.on_disk();
        let merge = async || user.worktrees.start_merge(path, git_dir, &tip).await;
        if let Some(lost) = lost {
            let merged = merge().await;
            assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{case}");
            let error = merged.unwrap_err().to_string();
            assert!(
                error.contains(&format!("merge: {lost}; move")),
                "{case}: {error}"
            );
            assert_eq!(user.on_disk(), disk, "{case}");
            std::fs::remove_file(path.join(ignored)).unwrap();
        }
        merge().await.unwrap();
        // One in progress is fine to start again.
        merge().await.unwrap();
        if lost.is_none() {
            assert_eq!(user.read(ignored).as_deref(), Some("mine\n"), "{case}");
            assert!(!user.turn().await.contains(&ignored.to_owned()), "{case}");
        }
    }
}

/// What a switch says of a file git doesn't track.
fn move_first(name: &str) -> String {
    format!(
        "Switching branches would overwrite or remove your files. Move them somewhere else first: \
         {name}."
    )
}

/// Git switches over an ignored file without a word, and in a sparse checkout over any untracked
/// one. So a switch of the user's own checkout that would lose one is refused and names it, and one
/// that wouldn't isn't.
#[tokio::test]
async fn a_switch_never_loses_a_file_git_doesnt_track() {
    let (committed, private, global) = (
        "repo/.gitignore",
        "repo/.git/info/exclude",
        ".config/git/ignore",
    );
    // Where the rule is, the rule, what the other branch has, the user's file, and what is named.
    let cases = [
        (committed, ".env", ".env", ".env", Some(".env")),
        (private, ".env", ".env", ".env", Some(".env")),
        (global, ".env", ".env", ".env", Some(".env")),
        (private, "", ".env", ".env", Some(".env")),
        (committed, "/conf/", "conf/a", "conf/a", Some("conf/a")),
        (committed, "/conf/", "conf", "conf/a", Some("conf/")),
        (committed, "/conf", "conf/a", "conf", Some("conf")),
        (committed, "/conf/", "conf/b", "conf/a", None),
    ];
    // The branch is made from the remote's in both.
    for (sparse, reference) in [(false, "origin/topic"), (true, "topic")] {
        for (rules, rule, theirs, mine, named) in cases {
            let case = format!("{rule} in {rules}, {theirs} over {mine}, sparse: {sparse}");
            let user = User::new(&[]).await;
            let repo = &user.repo;
            git(repo, &["switch", "-q", "-c", "other"]);
            write(&repo.join("README.md"), "theirs\n");
            write(&repo.join(theirs), "theirs\n");
            git(repo, &["add", "-A"]);
            git(repo, &["commit", "-q", "-m", "theirs"]);
            git(repo, &["switch", "-q", "main"]);
            git(repo, &["remote", "add", "origin", "gone"]);
            git(repo, &["update-ref", "refs/remotes/origin/topic", "other"]);
            if sparse {
                git(repo, &["sparse-checkout", "set", "conf"]);
            }
            write(&user.home.path().join(rules), &format!("{rule}\n"));
            write(&repo.join(mine), "mine\n");

            let read = |name: &str| std::fs::read_to_string(repo.join(name)).ok();
            let state = || git(repo, &["status", "--porcelain", "--branch"]);
            let before = state();
            let switch = async || user.worktrees.switch(repo, reference).await;
            if let Some(named) = named {
                let switched = switch().await;
                assert_eq!(read(mine).as_deref(), Some("mine\n"), "{case}");
                let error = switched.unwrap_err().to_string();
                assert_eq!(error, move_first(named), "{case}");
                assert_eq!(state(), before, "{case}");
                let moved = repo.join(named.trim_end_matches('/'));
                std::fs::rename(moved, user.home.path().join("moved")).unwrap();
            }
            switch().await.unwrap();
            assert_eq!(git(repo, &["branch", "--show-current"]), "topic", "{case}");
            let upstream = git(repo, &["rev-parse", "--abbrev-ref", "topic@{upstream}"]);
            assert_eq!(upstream, "origin/topic", "{case}");
            assert_eq!(read("README.md").as_deref(), Some("theirs\n"), "{case}");
            if named.is_none() {
                assert_eq!(read(mine).as_deref(), Some("mine\n"), "{case}");
            }
        }
    }
}

/// A file taken out of git but not yet committed so. When the other branch has none, git calls it
/// one it would remove, and moving it is enough. When the other branch has another version, git
/// refuses wherever the file is, until the change is committed or stashed.
#[tokio::test]
async fn a_switch_says_what_to_do_about_a_file_just_taken_out_of_git() {
    let commit_first = "Switching branches would overwrite your changes. Commit or stash them \
                        first: .env.";
    for (theirs, why) in [
        (None, move_first(".env")),
        (Some("theirs\n"), commit_first.to_owned()),
    ] {
        let user = User::new(&[]).await;
        let repo = &user.repo;
        let env = repo.join(".env");
        let commit = || {
            git(repo, &["add", "-A"]);
            git(repo, &["commit", "-q", "-m", "env"]);
        };
        write(&env, "base\n");
        commit();
        git(repo, &["switch", "-q", "-c", "other"]);
        match theirs {
            Some(text) => write(&env, text),
            None => std::fs::remove_file(&env).unwrap(),
        }
        commit();
        git(repo, &["switch", "-q", "main"]);
        git(repo, &["rm", "-q", "--cached", ".env"]);
        write(&repo.join(".git/info/exclude"), ".env\n");
        write(&env, "mine\n");

        let switched = user.worktrees.switch(repo, "other").await;
        assert_eq!(switched.unwrap_err().to_string(), why);
        assert_eq!(std::fs::read_to_string(&env).unwrap(), "mine\n");
        if theirs.is_none() {
            std::fs::rename(&env, user.home.path().join("env")).unwrap();
        } else {
            git(repo, &["commit", "-q", "-m", "without it"]);
            std::fs::remove_file(&env).unwrap();
        }
        user.worktrees.switch(repo, "other").await.unwrap();
    }
}

/// Neither what a switch leaves behind of a submodule nor a file called `HEAD` stops one, and a
/// checkout with no commit yet can switch, though not over a file.
#[tokio::test]
async fn a_switch_works_beside_a_submodule_and_before_the_first_commit() {
    let user = User::new(&[]).await;
    let repo = &user.repo;
    git(repo, &["switch", "-q", "-c", "other"]);
    let sub = repo.join("sub");
    write(&sub.join("a"), "a\n");
    git(&sub, &["init", "-q"]);
    for (name, value) in [("user.name", "Test User"), ("user.email", "t@example.com")] {
        git(&sub, &["config", name, value]);
    }
    git(&sub, &["add", "-A"]);
    git(&sub, &["commit", "-q", "-m", "a"]);
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "sub"]);
    git(repo, &["switch", "-q", "main"]);
    assert!(sub.join("a").exists());
    write(&repo.join("HEAD"), "mine\n");
    user.worktrees.switch(repo, "other").await.unwrap();

    git(repo, &["switch", "-q", "main"]);
    git(repo, &["switch", "-q", "--orphan", "empty"]);
    write(&repo.join("README.md"), "mine\n");
    let switched = user.worktrees.switch(repo, "main").await;
    assert_eq!(switched.unwrap_err().to_string(), move_first("README.md"));
    std::fs::remove_file(repo.join("README.md")).unwrap();
    user.worktrees.switch(repo, "main").await.unwrap();
}

/// Git has rules of its own for which branch a short name means. A switch doesn't go by them, since
/// it could check one branch for files in the way and take another. The name git lists works.
#[tokio::test]
async fn a_switch_takes_only_the_branch_it_checked() {
    // What git goes by, the commands that set it up, a name only git knows, and the one it lists.
    let cases: [(&str, &[&[&str]], &str, &str); 5] = [
        (
            "a default remote",
            &[
                &["remote", "add", "aaa", "gone"],
                &["remote", "add", "zzz", "gone"],
                &["update-ref", "refs/remotes/aaa/topic", "main"],
                &["update-ref", "refs/remotes/zzz/topic", "other"],
                &["config", "checkout.defaultRemote", "zzz"],
            ],
            "topic",
            "zzz/topic",
        ),
        (
            "a remote with a slash in its name",
            &[
                &["remote", "add", "team/one", "gone"],
                &["update-ref", "refs/remotes/team/one/topic", "other"],
            ],
            "topic",
            "team/one/topic",
        ),
        (
            "a remote with its own refspec",
            &[
                &["config", "remote.origin.url", "gone"],
                &[
                    "config",
                    "remote.origin.fetch",
                    "+refs/heads/*:refs/remotes/its/own/*",
                ],
                &["update-ref", "refs/remotes/its/own/topic", "other"],
            ],
            "topic",
            "its/own/topic",
        ),
        (
            "a tag with the name of a remote's branch",
            &[
                &["remote", "add", "origin", "gone"],
                &["update-ref", "refs/remotes/origin/topic", "other"],
                &["tag", "origin/topic", "main"],
            ],
            "tags/origin/topic",
            "origin/topic",
        ),
        ("the branch before this one", &[], "@{-1}", "other"),
    ];
    for (case, setup, short, listed) in cases {
        let user = User::new(&[]).await;
        let repo = &user.repo;
        let env = repo.join(".env");
        git(repo, &["switch", "-q", "-c", "other"]);
        write(&env, "theirs\n");
        git(repo, &["add", "-A"]);
        git(repo, &["commit", "-q", "-m", "theirs"]);
        git(repo, &["switch", "-q", "main"]);
        for args in setup {
            git(repo, args);
        }
        git(repo, &["sparse-checkout", "set", "conf"]);
        write(&env, "mine\n");

        let name_it = format!(
            "There isn't exactly one branch called {short}. Name it as Git lists it, such as main \
             or origin/main."
        );
        for (name, why) in [(short, name_it), (listed, move_first(".env"))] {
            let switched = user.worktrees.switch(repo, name).await;
            assert_eq!(std::fs::read_to_string(&env).unwrap(), "mine\n", "{case}");
            assert_eq!(switched.unwrap_err().to_string(), why, "{case}");
        }
        std::fs::remove_file(&env).unwrap();
        user.worktrees.switch(repo, listed).await.unwrap();
        let head = git(repo, &["rev-parse", "HEAD"]);
        assert_eq!(head, git(repo, &["rev-parse", "other"]), "{case}");
    }
}

/// The user's own filters run during a switch, and one can depend on the locale.
#[tokio::test]
async fn a_switch_leaves_the_users_filters_their_locale() {
    let user = User::with(&[], |_, environment| {
        environment.set("LC_ALL", "en_US.UTF-8");
    })
    .await;
    let repo = &user.repo;
    git(repo, &["switch", "-q", "-c", "other"]);
    write(&repo.join(".gitattributes"), "filtered filter=locale\n");
    write(&repo.join("filtered"), "text\n");
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "filtered"]);
    git(repo, &["switch", "-q", "main"]);
    let smudge = "cat >/dev/null; echo \"$LC_ALL\"";
    git(repo, &["config", "filter.locale.smudge", smudge]);

    user.worktrees.switch(repo, "other").await.unwrap();
    let locale = std::fs::read_to_string(repo.join("filtered")).unwrap();
    assert_eq!(locale, "en_US.UTF-8\n");
}

/// The check before a revert writes only inside its own folder.
#[cfg(unix)]
#[tokio::test]
async fn the_check_writes_inside_its_own_folder() {
    use std::os::unix::fs::symlink;
    let user = User::new(&[("other/.gitignore", "other\n")]).await;
    let (path, git_dir) = (&user.thread.path, &user.thread.git_dir);
    let other = user.home.path().join("other");
    std::fs::create_dir(path.join("web")).unwrap();
    symlink(&other, path.join("web/.gitignore")).unwrap();
    user.turn().await;
    user.remove("web");
    user.write("web/.gitignore/.gitignore", "mine\n");
    user.write("web/.gitignore/made/file", "mine\n");
    for one in ["web/.gitignore/.gitignore", "web/.gitignore/made/"] {
        let ignored = [one.to_owned()].into();
        let index = git_dir.join("index");
        let checked = user
            .worktrees
            .uncovered(path, git_dir, &index, "HEAD", &ignored);
        checked.await.unwrap_err();
        assert_eq!(files_with(&other, ""), [other.join(".gitignore")], "{one}");
        assert!(!other.join("made").exists(), "{one}");
        let text = std::fs::read_to_string(other.join(".gitignore"));
        assert_eq!(text.unwrap(), "other\n", "{one}");
    }
}

/// A data folder opened through a link is the same one.
#[cfg(unix)]
#[tokio::test]
async fn a_linked_data_folder_has_the_same_list() {
    let mut user = User::new(&[]).await;
    let list = user.worktrees.left_out_folder(&user.thread.path).unwrap();
    let link = user.home.path().join("link");
    std::os::unix::fs::symlink(user.home.path().join("data"), &link).unwrap();
    user.worktrees.root = link.join("worktrees");
    user.worktrees.left_out_root = link.join("left-out");
    user.revert_past(".env\n", &[".env"]).await.unwrap();
    assert!(list.exists());
    assert_eq!(user.turn().await, ["README.md"]);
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
