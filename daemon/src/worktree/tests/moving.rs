//! Moving a thread's work (PLX-1992) between two real clones of one origin, as the app does it.

use std::fmt::Write as _;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

use parallax_protocol::RunId;
use tempfile::TempDir;

use super::{git, git_output, init_repo, manager, rev_parse, write_sentinel_script};
use crate::backend::process::{Environment, Launcher};
use crate::paths::DataDir;
use crate::worktree::ignore::{PATHS, tests::files_with};
use crate::worktree::{
    CreatedWorktree, MoveError, MoveLimits, MovedWork, RunFolder, WorktreeError, WorktreeManager,
    short_hash,
};

/// A Git LFS that keeps files as they are, whatever the user's own configuration has.
const LFS: [&str; 4] = [
    "filter.lfs.clean=cat",
    "filter.lfs.smudge=cat",
    "filter.lfs.process=",
    "filter.lfs.required=false",
];

/// One computer: its clone of the origin, and its worktrees.
struct Computer {
    repo: PathBuf,
    worktrees: WorktreeManager,
    data: TempDir,
}

/// Two computers with clones of one origin, and a thread's worktree on the first, on a branch
/// that isn't pushed.
struct Move {
    temp: TempDir,
    origin: PathBuf,
    from: Computer,
    to: Computer,
    thread: CreatedWorktree,
}

fn computer(folder: &Path, name: &str, origin: &Path) -> Computer {
    let repo = folder.join(name);
    let mut clone = vec!["clone", "-q"];
    clone.extend(LFS.iter().flat_map(|setting| ["-c", setting]));
    clone.extend([origin.to_str().unwrap(), repo.to_str().unwrap()]);
    git(folder, &clone);
    git(&repo, &["config", "user.name", "Test User"]);
    git(&repo, &["config", "user.email", "test@example.com"]);
    let data = tempfile::tempdir().unwrap();
    Computer {
        repo: repo.canonicalize().unwrap(),
        worktrees: manager(data.path()),
        data,
    }
}

impl Move {
    async fn new() -> Self {
        Self::with(|_| {}).await
    }

    /// With `prepare` run in the repository before anyone clones it.
    async fn with(prepare: impl FnOnce(&Path)) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let seed = init_repo(&folder.path().join("seed"));
        for setting in LFS {
            let (name, value) = setting.split_once('=').unwrap();
            git(&seed, &["config", name, value]);
        }
        for name in ["staged", "unstaged", "both", "gone", "removed", "tool.sh"] {
            std::fs::write(seed.join(name), format!("{name}, first\n")).unwrap();
        }
        std::fs::write(seed.join(".gitignore"), ".env\nbuild/\n").unwrap();
        prepare(&seed);
        git(&seed, &["add", "-A"]);
        git(&seed, &["commit", "-q", "-m", "files"]);
        let origin = folder.path().join("origin.git");
        let paths = [seed.to_str().unwrap(), origin.to_str().unwrap()];
        git(
            folder.path(),
            &["clone", "-q", "--bare", paths[0], paths[1]],
        );
        git(&origin, &["config", "uploadpack.allowFilter", "true"]);
        let from = computer(folder.path(), "from", &origin);
        let to = computer(folder.path(), "to", &origin);
        let thread = from
            .worktrees
            .create_named(&from.repo, RunId::generate(), None, Some("the-work"))
            .await
            .unwrap();
        Self {
            temp: folder,
            origin,
            from,
            to,
            thread,
        }
    }

    fn folder(&self) -> RunFolder<'_> {
        RunFolder::Worktree {
            path: &self.thread.path,
            git_dir: &self.thread.git_dir,
        }
    }

    fn write(&self, name: &str, text: impl AsRef<[u8]>) {
        let path = self.thread.path.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn git(&self, args: &[&str]) {
        git(&self.thread.path, args);
    }

    /// What the app does up to the bundle: asks both computers, then packs.
    async fn pack(&self) -> Result<MovedWork, MoveError> {
        let (from, to) = (&self.from, &self.to);
        let work = from
            .worktrees
            .inspect_work(self.folder(), &from.repo)
            .await?;
        let held = to
            .worktrees
            .held_commits(
                &to.repo,
                &work.pushed,
                &work.commits,
                work.branch.as_deref(),
            )
            .await?;
        let bundle = self.temp.path().join(format!("{}", RunId::generate()));
        let packed = from
            .worktrees
            .pack_work(
                self.folder(),
                &from.repo,
                RunId::generate(),
                &held.commits,
                held.branch_tip.as_deref(),
                &bundle,
            )
            .await?;
        assert_eq!(packed.branch, work.branch);
        Ok(MovedWork {
            bundle,
            tip: packed.tip,
            branch: packed.branch,
        })
    }

    async fn receive(&self, work: &MovedWork) -> Result<CreatedWorktree, MoveError> {
        self.to
            .worktrees
            .create_moved(&self.to.repo, RunId::generate(), work)
            .await
    }

    async fn run(&self) -> Result<CreatedWorktree, MoveError> {
        self.receive(&self.pack().await?).await
    }

    /// The message of the refusal both checks give, before the other computer is asked anything.
    async fn refusal(&self) -> String {
        let before = state(&self.thread.path);
        let from = &self.from;
        let error = from
            .worktrees
            .inspect_work(self.folder(), &from.repo)
            .await
            .unwrap_err();
        let packed = self
            .from
            .worktrees
            .pack_work(
                self.folder(),
                &from.repo,
                RunId::generate(),
                &[],
                None,
                &self.temp.path().join("refused"),
            )
            .await
            .unwrap_err();
        assert_eq!(packed.to_string(), error.to_string());
        assert!(!matches!(error, MoveError::Git(_)), "{error}");
        assert_eq!(state(&self.thread.path), before, "nothing changed");
        error.to_string()
    }
}

/// Everything `git` and the disk say about the folder at `path`: its commit, its status, its staged
/// and unstaged changes, and each file's mode and contents, ignored files aside.
fn state(path: &Path) -> Vec<String> {
    let mut state = vec![rev_parse(path, "HEAD")];
    for args in [
        &["status", "--porcelain=v2", "--untracked-files=all"][..],
        &["diff", "--cached", "--binary"],
        &["diff", "--binary"],
    ] {
        state.push(git_output(path, args));
    }
    let files = git_output(
        path,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
    );
    for name in files.split('\0').filter(|name| !name.is_empty()) {
        let file = path.join(name);
        let Ok(meta) = file.symlink_metadata() else {
            state.push(format!("{name} gone"));
            continue;
        };
        let contents = if meta.is_symlink() {
            std::fs::read_link(&file)
                .unwrap()
                .into_os_string()
                .into_encoded_bytes()
        } else if meta.is_dir() {
            // A submodule, or a repository inside the folder.
            Vec::new()
        } else {
            std::fs::read(&file).unwrap()
        };
        state.push(format!(
            "{name} {} {}",
            meta.permissions().mode() & 0o111,
            crate::sha256_hex(&contents)
        ));
    }
    state
}

/// The refs of `repo` a user or a later move could notice.
fn refs(repo: &Path) -> String {
    git_output(repo, &["for-each-ref"])
}

#[tokio::test]
async fn every_state_of_a_threads_work_arrives() {
    let m = Move::new().await;
    // Two commits only this thread has.
    m.write("committed", "in a commit\n");
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "one"]);
    m.write("committed", "in a second commit\n");
    m.git(&["commit", "-q", "-am", "two"]);
    // Every way a file can differ from the index, and the index from the commit.
    m.write("staged", "staged, second\n");
    m.write("both", "both, staged\n");
    m.write("new staged", "new and staged\n");
    m.write("added then deleted", "staged only\n");
    m.git(&["add", "staged", "both", "new staged", "added then deleted"]);
    m.git(&["rm", "-q", "removed"]);
    m.write("both", "both, then edited\n");
    m.write("unstaged", "unstaged, second\n");
    std::fs::remove_file(m.thread.path.join("gone")).unwrap();
    std::fs::remove_file(m.thread.path.join("added then deleted")).unwrap();
    m.write("a folder/ünïcode \"name\"\nof two lines", "untracked\n");
    m.write("bytes", [0, 159, 146, 150, 13, 10, 0]);
    let tool = m.thread.path.join("tool.sh");
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    symlink("../../outside", m.thread.path.join("a link")).unwrap();
    m.write(".env", "SECRET=1\n");
    m.write("build/out", "ignored\n");

    let before = state(&m.thread.path);
    let index = std::fs::read(m.thread.git_dir.join("index")).unwrap();
    let (source_refs, origin_refs) = (refs(&m.from.repo), refs(&m.origin));
    let work = m.pack().await.unwrap();
    assert_eq!(m.pack().await.unwrap().tip, work.tip, "the same work again");
    assert_eq!(refs(&m.from.repo), source_refs);
    assert_eq!(
        std::fs::read(m.thread.git_dir.join("index")).unwrap(),
        index
    );

    let moved = m.receive(&work).await.unwrap();
    assert_eq!(state(&moved.path), before);
    assert_eq!(state(&m.thread.path), before, "the source is as it was");
    assert_eq!(refs(&m.origin), origin_refs, "nothing was pushed");
    assert!(!moved.path.join(".env").exists(), "ignored files stay");
    assert!(!moved.path.join("build").exists());
    assert_eq!(moved.branch, "parallax/the-work", "it keeps its branch");
    assert_eq!(
        git_output(&moved.path, &["branch", "--show-current"]),
        moved.branch
    );
    assert_eq!(moved.base, rev_parse(&m.thread.path, "HEAD"));
}

#[tokio::test]
async fn a_thread_with_nothing_uncommitted_moves_from_the_users_own_checkout() {
    let mut m = Move::new().await;
    // A Current checkout thread on the default branch, which stays the user's on both computers.
    m.thread.path = m.from.repo.clone();
    let folder = RunFolder::Checkout(&m.from.repo);
    let work = m
        .from
        .worktrees
        .inspect_work(folder, &m.from.repo)
        .await
        .unwrap();
    assert_eq!(work.branch, None);
    assert_eq!(work.pushed, [rev_parse(&m.from.repo, "HEAD")]);
    let bundle = m.temp.path().join("bundle");
    let run = RunId::generate();
    let packed = m
        .from
        .worktrees
        .pack_work(folder, &m.from.repo, run, &work.commits, None, &bundle)
        .await
        .unwrap();
    let work = MovedWork {
        bundle,
        tip: packed.tip,
        branch: None,
    };
    let moved = m.receive(&work).await.unwrap();
    assert_eq!(state(&moved.path), state(&m.from.repo));
    assert_ne!(moved.branch, "main");
}

/// The commits it builds on can be ones the target has only in `origin`, and the target can be a
/// partial clone, as `repo/clone` makes.
#[tokio::test]
async fn it_builds_on_what_the_target_can_fetch() {
    let mut m = Move::new().await;
    let partial = m.temp.path().join("partial");
    let url = format!("file://{}", m.origin.display());
    let args = [
        "clone",
        "-q",
        "--filter=blob:none",
        &url,
        partial.to_str().unwrap(),
    ];
    git(m.temp.path(), &args);
    m.to.repo = partial.canonicalize().unwrap();
    m.write("pushed", vec![7; 100_000]);
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "pushed"]);
    m.git(&["push", "-q", "origin", "HEAD"]);
    m.write("staged", "one line more\n");

    let work = m.pack().await.unwrap();
    let size = std::fs::metadata(&work.bundle).unwrap().len();
    assert!(size < 2_000, "the pushed commit isn't in it: {size} bytes");
    let moved = m.receive(&work).await.unwrap();
    assert_eq!(state(&moved.path), state(&m.thread.path));
}

#[tokio::test]
async fn the_branch_is_kept_and_none_that_is_there_changes() {
    let m = Move::new().await;
    let branch = m.thread.branch.as_str();
    let to = &m.to;
    m.write("staged", "second\n");
    m.git(&["commit", "-q", "-am", "work"]);
    let head = rev_parse(&m.thread.path, "HEAD");
    let work = m.pack().await.unwrap();
    let first = m.receive(&work).await.unwrap();
    assert_eq!(first.branch, branch);
    assert_eq!(rev_parse(&to.repo, branch), head);

    // A folder there has it checked out, so the next one gets another name beside it.
    let receive = async |work: &MovedWork| {
        let run = RunId::generate();
        let made = to.worktrees.create_moved(&to.repo, run, work).await;
        made.map(|made| (made, format!("{branch}-{}", short_hash(&run.to_string()))))
    };
    let (second, beside) = receive(&m.pack().await.unwrap()).await.unwrap();
    assert_eq!(second.branch, beside);
    for made in [&first, &second] {
        let removed = to.worktrees.remove(&to.repo, &made.path, &made.branch);
        removed.await.unwrap();
    }

    // So does one beside a branch that is only behind, which stays with its settings when the
    // moved thread is deleted.
    git(&to.repo, &["branch", branch]);
    let upstream = format!("branch.{branch}.merge");
    git(&to.repo, &["config", &upstream, "refs/heads/theirs"]);
    let before = refs(&to.repo);
    let (third, beside) = receive(&m.pack().await.unwrap()).await.unwrap();
    assert_eq!(third.branch, beside);
    let removed = to.worktrees.remove(&to.repo, &third.path, &third.branch);
    removed.await.unwrap();
    assert_eq!(refs(&to.repo), before);
    assert_eq!(
        git_output(&to.repo, &["config", &upstream]),
        "refs/heads/theirs"
    );

    // One with commits the thread lacks stops the move, whether or not the source knows them.
    let tree = format!("{branch}^{{tree}}");
    let theirs = ["commit-tree", &tree, "-p", branch, "-m", "theirs"];
    let theirs = git_output(&to.repo, &theirs);
    git(&to.repo, &["branch", "-f", branch, &theirs]);
    for ahead in [
        m.pack().await.unwrap_err(),
        m.receive(&work).await.unwrap_err(),
    ] {
        let MoveError::Refused(why) = ahead else {
            panic!("{ahead:?}");
        };
        assert!(why.contains("has commits this thread doesn't"), "{why}");
    }
    assert_eq!(rev_parse(&to.repo, branch), theirs);
}

/// Whatever the source says its branch is, the target's default branch stays where it is, also once
/// the moved thread is deleted.
#[tokio::test]
async fn the_targets_default_branch_is_never_the_threads() {
    let m = Move::new().await;
    let to = &m.to;
    git(&to.repo, &["checkout", "-q", "-b", "elsewhere"]);
    m.write("staged", "second\n");
    m.git(&["commit", "-q", "-am", "work"]);
    let before = refs(&to.repo);
    let work = m.pack().await.unwrap();
    for named in ["main", "MAIN"] {
        let work = MovedWork {
            branch: Some(named.to_owned()),
            ..work.clone()
        };
        let moved = m.receive(&work).await.unwrap();
        assert!(moved.branch.starts_with("parallax/"), "{}", moved.branch);
        let removed = to.worktrees.remove(&to.repo, &moved.path, &moved.branch);
        removed.await.unwrap();
        assert_eq!(refs(&to.repo), before, "{named}");
    }
}

/// A failure at either end of making the worktree leaves no worktree, branch, or note.
#[tokio::test]
async fn a_worktree_that_cant_be_made_leaves_nothing() {
    let m = Move::new().await;
    let to = &m.to;
    m.write("staged", "second\n");
    let work = m.pack().await.unwrap();
    let before = refs(&to.repo);
    let left = || {
        let folder = std::fs::read_dir(to.data.path().join("worktrees")).unwrap();
        let project = folder.map(|entry| entry.unwrap().path()).next().unwrap();
        std::fs::read_dir(project).unwrap().count()
    };
    // Git makes the branch, then finds it can't add the worktree.
    let metadata = to.repo.join(".git/worktrees");
    std::fs::write(&metadata, "").unwrap();
    let failed = m.receive(&work).await;
    assert!(matches!(failed, Err(MoveError::Git(_))), "{failed:?}");
    assert_eq!((refs(&to.repo), left()), (before.clone(), 0));
    std::fs::remove_file(&metadata).unwrap();
    // The files can't be written.
    git(&to.repo, &["config", "checkout.workers", "none"]);
    let failed = m.receive(&work).await;
    assert!(matches!(failed, Err(MoveError::Git(_))), "{failed:?}");
    assert_eq!((refs(&to.repo), left()), (before, 0));
    assert_eq!(super::worktree_count(&to.repo), 1);
    git(&to.repo, &["config", "--unset", "checkout.workers"]);
    assert_eq!(m.receive(&work).await.unwrap().branch, m.thread.branch);
}

/// plxd died partway through a move, so no run is recorded. The next try starts over, under the
/// same branch name. A folder that was kept when its thread was deleted isn't taken for that.
#[tokio::test]
async fn a_try_that_died_partway_starts_over() {
    let m = Move::new().await;
    let to = &m.to;
    m.write("staged", "second\n");
    m.write("new", "new\n");
    let before = state(&m.thread.path);
    let run = RunId::generate();
    let receive = async || {
        let work = m.pack().await.unwrap();
        to.worktrees.create_moved(&to.repo, run, &work).await
    };
    let died = receive().await.unwrap();
    std::fs::remove_file(died.path.join("staged")).unwrap();
    let again = receive().await.unwrap();
    assert_eq!((&again.path, &again.branch), (&died.path, &died.branch));
    assert_eq!(state(&again.path), before);

    // While git was adding it, which leaves it locked and with nothing in it.
    std::fs::remove_dir_all(&again.path).unwrap();
    std::fs::write(again.git_dir.join("locked"), "initializing").unwrap();
    let again = receive().await.unwrap();
    assert_eq!((&again.path, &again.branch), (&died.path, &died.branch));
    assert_eq!(state(&again.path), before);
    assert_eq!(super::worktree_count(&to.repo), 2);

    to.worktrees.keep_moved(&again.path).await;
    std::fs::write(again.path.join("since"), "the user's\n").unwrap();
    let beside = receive().await.unwrap();
    assert_ne!(beside.path, again.path);
    assert_eq!(state(&beside.path)[2..], before[2..]);
    assert!(again.path.join("since").exists());
}

/// The target keeps the commits of a try that failed after its bundle was unpacked, with nothing
/// that leads to them, and maybe not all of their files. The next bundle can't build on those.
#[tokio::test]
async fn a_failed_try_leaves_nothing_the_next_one_builds_on() {
    let mut m = Move::new().await;
    m.write("committed", "in a commit\n");
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "not pushed"]);
    let work = m.pack().await.unwrap();
    let limits = MoveLimits::default();
    let all = m.to.worktrees.clone();
    m.to.worktrees = all.clone().with_move_limits(MoveLimits {
        objects: 1,
        ..limits
    });
    let failed = m.receive(&work).await;
    assert!(matches!(failed, Err(MoveError::TooLarge(_))), "{failed:?}");
    let head = rev_parse(&m.thread.path, "HEAD");
    git(&m.to.repo, &["cat-file", "-e", &head]);
    m.to.worktrees = all;
    let moved = m.run().await.unwrap();
    assert_eq!(state(&moved.path), state(&m.thread.path));

    m.write("committed", "in another commit\n");
    m.git(&["commit", "-q", "-am", "not pushed either"]);
    let head = rev_parse(&m.thread.path, "HEAD");
    let commit = Command::new("git")
        .args(["cat-file", "commit", &head])
        .current_dir(&m.thread.path)
        .output()
        .unwrap();
    let file = m.temp.path().join("commit");
    std::fs::write(&file, commit.stdout).unwrap();
    let file = file.to_str().unwrap();
    let kept = git_output(&m.to.repo, &["hash-object", "-t", "commit", "-w", file]);
    assert_eq!(kept, head);
    let moved = m.run().await.unwrap();
    assert_eq!(state(&moved.path), state(&m.thread.path));
}

#[tokio::test]
async fn what_a_move_cant_carry_is_refused_with_what_to_do() {
    // A repository of its own inside the folder.
    let m = Move::new().await;
    init_repo(&m.thread.path.join("vendor/inner"));
    let why = m.refusal().await;
    assert!(why.contains("vendor/inner"), "{why}");

    // A merge under way, whose conflict is staged as resolved, and then one that isn't.
    let m = Move::new().await;
    m.git(&["checkout", "-q", "-b", "other"]);
    m.write("both", "theirs\n");
    m.git(&["commit", "-q", "-am", "theirs"]);
    m.git(&["checkout", "-q", &m.thread.branch]);
    m.write("both", "ours\n");
    m.git(&["commit", "-q", "-am", "ours"]);
    let merge = Command::new("git")
        .args(["merge", "-q", "other"])
        .current_dir(&m.thread.path)
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let why = m.refusal().await;
    assert!(why.contains("in the middle of a merge"), "{why}");
    std::fs::remove_file(m.thread.git_dir.join("MERGE_HEAD")).unwrap();
    let why = m.refusal().await;
    assert!(why.contains("merge conflicts in both"), "{why}");

    // A submodule with changes.
    let folder = tempfile::tempdir().unwrap();
    let library = init_repo(&folder.path().join("library"));
    let add = [
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "add",
        library.to_str().unwrap(),
        "lib",
    ];
    let m = Move::with(|seed| git(seed, &add)).await;
    git(
        &m.thread.path,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "--quiet",
            "update",
            "--init",
        ],
    );
    m.from
        .worktrees
        .inspect_work(m.folder(), &m.from.repo)
        .await
        .expect("a submodule with no changes is fine");
    m.write("lib/README.md", "changed in the submodule\n");
    let why = m.refusal().await;
    assert!(why.contains("submodule") && why.contains("lib"), "{why}");

    // The submodule's change committed there and here, and pushed nowhere.
    let lib = m.thread.path.join("lib");
    let identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    git(
        &lib,
        &[&identity[..], &["commit", "-q", "-am", "theirs"]].concat(),
    );
    m.git(&["commit", "-q", "-am", "a new version"]);
    let why = m.refusal().await;
    assert!(why.contains("submodule lib that isn't pushed"), "{why}");
    git(&lib, &["push", "-q", "origin", "HEAD:refs/heads/pushed"]);
    m.run().await.unwrap();

    // No commit at all.
    let m = Move::new().await;
    m.git(&["checkout", "-q", "--orphan", "empty"]);
    let error = m.pack().await.unwrap_err();
    assert!(error.to_string().contains("no commits yet"), "{error}");
}

/// What a revert left out is for the thread's own worktree. A submodule's Git folder has no part in
/// it: neither a list nor a setting there counts, and it gets no copy.
#[tokio::test]
async fn a_submodule_has_no_part_in_what_is_left_out() {
    let m = Move::new().await;
    let other = m.temp.path().join("other");
    std::fs::write(&other, "marker\n").unwrap();
    let lib = init_repo(&m.thread.path.join("lib"));
    git(&lib, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    m.git(&["add", "lib"]);
    m.git(&["commit", "-q", "-m", "a submodule"]);
    let list = lib.join(".git").join(PATHS);
    let inspected = async || {
        let from = &m.from;
        let work = from.worktrees.inspect_work(m.folder(), &from.repo).await;
        work.unwrap();
        for folder in [&m.thread.path, from.data.path()] {
            assert_eq!(files_with(folder, "marker"), Vec::<PathBuf>::new());
        }
    };
    symlink(&other, &list).unwrap();
    inspected().await;

    std::fs::remove_file(&list).unwrap();
    std::fs::write(&list, "file\0").unwrap();
    let setting = other.to_str().unwrap();
    git(&lib, &["config", "core.excludesFile", setting]);
    inspected().await;
}

/// Work that no status or commit of git's shows.
#[tokio::test]
async fn what_git_would_leave_out_without_a_word_is_refused() {
    // An edit it was told to overlook. An overlooked file with none is fine, and so is one a sparse
    // checkout left out.
    for (on, off) in [
        ("--skip-worktree", "--no-skip-worktree"),
        ("--assume-unchanged", "--no-assume-unchanged"),
    ] {
        let m = Move::new().await;
        m.git(&["update-index", on, "both", "unstaged"]);
        m.git(&["update-index", "--skip-worktree", "gone"]);
        std::fs::remove_file(m.thread.path.join("gone")).unwrap();
        m.pack().await.unwrap();
        m.write("unstaged", "only here\n");
        let why = m.refusal().await;
        assert!(why.contains("overlook edits to unstaged,"), "{why}");
        m.git(&["update-index", off, "unstaged"]);
        m.pack().await.unwrap();
    }

    // A repository in a folder whose files are the thread's.
    let m = Move::new().await;
    m.write("vendor/kept", "tracked\n");
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "vendor"]);
    git(&m.thread.path.join("vendor"), &["init", "-q"]);
    let why = m.refusal().await;
    assert!(why.contains("inside it") && why.contains("vendor"), "{why}");

    // A folder and a file it can't read.
    let m = Move::new().await;
    let mode = |name: &str, mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(m.thread.path.join(name), mode).unwrap();
    };
    m.write("closed/file", "in a folder\n");
    mode("closed", 0o000);
    let why = m.refusal().await;
    mode("closed", 0o755);
    assert!(
        why.contains("can't read") && why.contains("closed"),
        "{why}"
    );
    mode("closed/file", 0o000);
    let from = &m.from;
    let error = from.worktrees.inspect_work(m.folder(), &from.repo).await;
    let why = error.unwrap_err().to_string();
    assert!(why.contains("can't read closed/file"), "{why}");

    // The rest of a cherry-pick of two commits, once the first is done.
    let m = Move::new().await;
    m.git(&["checkout", "-q", "-b", "other"]);
    for text in ["theirs, one\n", "theirs, two\n"] {
        m.write("both", text);
        m.git(&["commit", "-q", "-am", "theirs"]);
    }
    m.git(&["checkout", "-q", &m.thread.branch]);
    m.write("both", "ours\n");
    m.git(&["commit", "-q", "-am", "ours"]);
    let pick = Command::new("git")
        .args(["cherry-pick", "other~1", "other"])
        .current_dir(&m.thread.path)
        .output()
        .unwrap();
    assert!(!pick.status.success());
    m.write("both", "resolved\n");
    m.git(&["commit", "-q", "-am", "the first of them"]);
    let why = m.refusal().await;
    assert!(why.contains("a cherry-pick or revert of several"), "{why}");
}

/// `git status` lists an edit outside a sparse checkout, which a plain `git add` leaves out.
#[tokio::test]
async fn work_outside_a_sparse_checkout_moves() {
    let m = Move::with(|seed| {
        for name in ["a/1", "b/1", "b/2"] {
            std::fs::create_dir_all(seed.join(name).parent().unwrap()).unwrap();
            std::fs::write(seed.join(name), format!("{name}, first\n")).unwrap();
        }
    })
    .await;
    m.git(&["sparse-checkout", "set", "a"]);
    assert!(!m.thread.path.join("b").exists());
    m.write("b/1", "edited outside\n");
    m.write("b/new", "new outside\n");
    let status = |path: &Path| git_output(path, &["status", "--porcelain", "-uall"]);
    assert_eq!(status(&m.thread.path), "M b/1\n?? b/new");
    let moved = m.run().await.unwrap();
    assert_eq!(status(&moved.path), "M b/1\n?? b/new");
    let read = |name| std::fs::read_to_string(moved.path.join(name)).unwrap();
    assert_eq!(read("b/1"), "edited outside\n");
    assert_eq!(read("b/new"), "new outside\n");
    assert_eq!(read("b/2"), "b/2, first\n");
}

/// The mode of the file at `path`.
fn mode(path: &Path) -> u32 {
    path.metadata().unwrap().permissions().mode() & 0o777
}

#[tokio::test]
async fn a_file_only_its_owner_can_use_stays_that_way() {
    let m = Move::new().await;
    let set = |name: &str, mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(m.thread.path.join(name), mode).unwrap();
    };
    m.write("a \"quoted\"\nname", "new\n");
    set("a \"quoted\"\nname", 0o600);
    m.write("run", "new\n");
    set("run", 0o700);
    m.write("both", "staged\n");
    m.git(&["add", "both"]);
    set("both", 0o600);
    m.write("shared", "new\n");
    // Nothing to carry, as any checkout of it has the usual mode.
    set("gone", 0o600);
    let before = state(&m.thread.path);
    let moved = m.run().await.unwrap();
    assert_eq!(state(&moved.path), before);
    assert_eq!(mode(&moved.path.join("a \"quoted\"\nname")), 0o600);
    assert_eq!(mode(&moved.path.join("run")), 0o700);
    assert_eq!(mode(&moved.path.join("both")), 0o600);
    assert_ne!(mode(&moved.path.join("shared")), 0o600);
    assert_ne!(mode(&moved.path.join("gone")), 0o600);
}

/// Two filters, as nbstripout, which only leaves something out of a commit, and git-crypt, which
/// also changes a file on its way back.
const FILTERS: &str = "[filter \"strip\"]\n\tclean = sed /output/d\n\
                       [filter \"seal\"]\n\tclean = tr a-z n-za-m\n\tsmudge = tr a-z n-za-m\n";

/// A move whose repository has a file for each of [`FILTERS`], `notes.ipynb` and `a.key`, which the
/// first computer has. The thread has its folder from before.
async fn filtered() -> Move {
    let m = Move::with(|seed| {
        let attributes = "*.ipynb filter=strip\n*.key filter=seal\n*.bin filter=lfs\n";
        std::fs::write(seed.join(".gitattributes"), attributes).unwrap();
        std::fs::write(seed.join("notes.ipynb"), "code\n").unwrap();
        std::fs::write(seed.join("a.key"), "frperg\n").unwrap();
        std::fs::write(seed.join("model.bin"), "pointer\n").unwrap();
    })
    .await;
    configure(&m.from.repo, FILTERS);
    std::fs::remove_file(m.thread.path.join("a.key")).unwrap();
    m.git(&["checkout", "-q", "--", "a.key"]);
    m
}

/// Adds `settings` to the repository's own configuration.
fn configure(repo: &Path, settings: &str) {
    let config = repo.join(".git/config");
    let all = std::fs::read_to_string(&config).unwrap() + settings;
    std::fs::write(config, all).unwrap();
}

/// A repository with a filter moves once its file is committed, as before (0104). The other
/// computer's own filters write its files, and it has the thread's changes and no other.
#[tokio::test]
async fn committed_files_go_through_the_targets_own_filters() {
    let mut m = filtered().await;
    m.write("a.key", "newer\n");
    m.git(&["commit", "-q", "-am", "a newer key"]);
    m.write("notes.ipynb", "code\noutput\n");
    m.git(&["add", "-A"]);
    m.write("staged", "staged, second\n");
    m.git(&["add", "staged"]);
    m.write("unstaged", "unstaged, second\n");
    std::fs::remove_file(m.thread.path.join("gone")).unwrap();
    m.write("new", "new\n");
    let status = |path: &Path| git_output(path, &["status", "--porcelain"]);
    let before = status(&m.thread.path);
    assert_eq!(before, "D gone\nM  staged\n M unstaged\n?? new");
    let from = &m.from;
    let work = from.worktrees.inspect_work(m.folder(), &from.repo).await;
    assert_eq!(work.unwrap().filtered.as_deref(), Some("a.key"));

    // With none there, as a new worktree there has them: what git keeps.
    let read =
        |moved: &CreatedWorktree, name| std::fs::read_to_string(moved.path.join(name)).unwrap();
    let moved = m.run().await.unwrap();
    assert_eq!(read(&moved, "a.key"), "arjre\n");
    assert_eq!(read(&moved, "notes.ipynb"), "code\n");
    assert_eq!(status(&moved.path), before);
    let (repo, path) = (&m.to.repo, &moved.path);
    let removed = m.to.worktrees.remove(repo, path, &moved.branch);
    removed.await.unwrap();

    // The user's, for every repository, and Git LFS's, which stays off.
    let _home = m.to.home(&[(".gitconfig", FILTERS)]);
    let ran = m.temp.path().join("ran");
    let lfs = m.temp.path().join("lfs.sh");
    write_sentinel_script(&lfs, &ran);
    let lfs = lfs.to_str().unwrap();
    git(&m.to.repo, &["config", "filter.lfs.process", lfs]);
    git(&m.to.repo, &["config", "filter.lfs.required", "true"]);
    let work = m.pack().await.unwrap();
    let moved = m.receive(&work).await.unwrap();
    assert_eq!(read(&moved, "a.key"), "newer\n");
    assert_eq!(read(&moved, "notes.ipynb"), "code\n");
    assert_eq!(read(&moved, "unstaged"), "unstaged, second\n");
    // A copy is as it arrived after that, too.
    let as_moved = async || {
        let checked = m.to.worktrees.is_as_moved(&moved.path, &work.tip).await;
        checked.unwrap()
    };
    assert!(as_moved().await);
    assert!(!ran.exists(), "Git LFS's stays off");
    for setting in LFS {
        let (name, value) = setting.split_once('=').unwrap();
        git(&m.to.repo, &["config", name, value]);
    }
    configure(&m.to.repo, FILTERS);
    assert_eq!(status(&moved.path), before);
    std::fs::write(moved.path.join("a.key"), "edited\n").unwrap();
    assert!(!as_moved().await);
}

/// What the filter leaves out isn't in git, so a move can't carry it.
#[tokio::test]
async fn an_uncommitted_file_a_filter_changes_is_refused() {
    let m = filtered().await;
    m.write("notes.ipynb", "more code\noutput\n");
    let why = m.refusal().await;
    assert!(
        why.contains("notes.ipynb has uncommitted changes, and Git's strip filter"),
        "{why}"
    );
    m.git(&["add", "-A"]);
    assert_eq!(m.refusal().await, why, "nor a staged one");
    m.git(&["commit", "-q", "-m", "more"]);
    m.write("new.key", "new\n");
    let why = m.refusal().await;
    assert!(why.contains("new.key") && why.contains("seal"), "{why}");
    // Deleting one doesn't pass it through anything.
    for name in ["new.key", "a.key"] {
        std::fs::remove_file(m.thread.path.join(name)).unwrap();
    }
    configure(&m.to.repo, FILTERS);
    let moved = m.run().await.unwrap();
    assert!(!moved.path.join("a.key").exists());

    // The filter is only on the other computer.
    let m = Move::with(|seed| {
        std::fs::write(seed.join(".gitattributes"), "both filter=strip\n").unwrap();
    })
    .await;
    configure(&m.to.repo, FILTERS);
    m.write("both", "both, second\noutput\n");
    let why = refused_there(&m).await;
    assert!(
        why.contains("both has uncommitted changes, and the other computer's strip filter"),
        "{why}"
    );
    m.git(&["commit", "-q", "-am", "both"]);
    let moved = m.run().await.unwrap();
    let both = std::fs::read_to_string(moved.path.join("both")).unwrap();
    assert_eq!(both, "both, second\noutput\n", "as it was committed");
}

/// Git runs a filter's `clean` to put a file in a commit and to see whether it changed. A checkout
/// doesn't, so neither does a move, nor the check before one is undone.
#[tokio::test]
async fn a_move_never_runs_a_filters_clean() {
    let m = Move::with(|seed| {
        let attributes = "*.ipynb filter=strip\n*.key filter=seal\n";
        std::fs::write(seed.join(".gitattributes"), attributes).unwrap();
        std::fs::write(seed.join("notes.ipynb"), "code\noutput\n").unwrap();
        std::fs::write(seed.join("a.key"), "key\n").unwrap();
    })
    .await;
    let ran = m.temp.path().join("ran");
    let clean = m.temp.path().join("clean.sh");
    write_sentinel_script(&clean, &ran);
    let clean = clean.display();
    configure(
        &m.to.repo,
        &format!(
            "[filter \"strip\"]\n\tclean = {clean}\n\trequired = true\n\
             [filter \"seal\"]\n\tclean = {clean}\n\tsmudge = sed p\n"
        ),
    );
    m.write("new", "new\n");
    let work = m.pack().await.unwrap();
    let moved = m.receive(&work).await.unwrap();
    let there = |name: &str| moved.path.join(name);
    let read = |name| std::fs::read_to_string(there(name)).unwrap();
    assert_eq!(read("notes.ipynb"), "code\noutput\n");
    assert_eq!(read("a.key"), "key\nkey\n");
    // Git has it as it is now, so no `clean` is needed later to see that it's unchanged.
    let index = git_output(&moved.path, &["ls-files", "--debug", "a.key"]);
    assert!(index.contains("size: 8"), "{index}");

    let as_moved = async || {
        let checked = m.to.worktrees.is_as_moved(&moved.path, &work.tip).await;
        checked.unwrap()
    };
    assert!(as_moved().await);
    for (name, was) in [("a.key", "key\nkey\n"), ("notes.ipynb", "code\noutput\n")] {
        std::fs::write(there(name), "by hand\n").unwrap();
        assert!(!as_moved().await, "{name}");
        std::fs::write(there(name), was).unwrap();
        assert!(as_moved().await, "{name}");
    }
    let set = |mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(there("a.key"), mode).unwrap();
    };
    let was = mode(&there("a.key"));
    set(0o755);
    assert!(!as_moved().await, "its mode");
    set(was);
    assert!(as_moved().await);
    std::fs::remove_file(there("a.key")).unwrap();
    assert!(!as_moved().await, "a deleted one");
    assert!(!ran.exists());
}

/// A filter can write a `.gitattributes`, which can then name another. Only the filters the files
/// had before that, which were checked, run.
#[tokio::test]
async fn only_the_filters_that_were_checked_run() {
    let m = Move::new().await;
    let ran = m.temp.path().join("ran");
    let script = m.temp.path().join("other.sh");
    write_sentinel_script(&script, &ran);
    configure(
        &m.to.repo,
        &format!(
            "{FILTERS}[filter \"other\"]\n\tclean = cat\n\tsmudge = {}\n",
            script.display()
        ),
    );
    // The last line is `*.key filter=other` once `seal` has written it. Git reads a folder's file
    // again when it comes back to the folder, and the files are in no order.
    let attributes = ".gitattributes filter=seal\n*.key filter=seal\n*.xrl svygre=bgure\n";
    for folder in ["one", "two", "three"] {
        m.write(&format!("{folder}/.gitattributes"), attributes);
        for n in 0..12 {
            m.write(&format!("{folder}/{n}.key"), "frperg\n");
        }
    }
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "attributes"]);
    let moved = m.run().await.unwrap();
    let written = std::fs::read_to_string(moved.path.join("one/.gitattributes")).unwrap();
    assert!(written.ends_with("*.key filter=other\n"), "{written}");
    assert!(!ran.exists());
}

/// Why the target refuses the work, leaving no worktree or branch there and the source as it was.
async fn refused_there(m: &Move) -> String {
    let work = m.pack().await.unwrap();
    let (before, there) = (state(&m.thread.path), refs(&m.to.repo));
    let error = m.receive(&work).await.unwrap_err();
    assert!(matches!(error, MoveError::Refused(_)), "{error:?}");
    assert_eq!(state(&m.thread.path), before, "the source is as it was");
    assert_eq!(refs(&m.to.repo), there);
    assert_eq!(super::worktree_count(&m.to.repo), 1);
    error.to_string()
}

/// A filter's command comes from the target's own configuration. What arrives picks one by name,
/// and can't bring one, or change a script that one runs.
#[tokio::test]
async fn what_arrives_cant_bring_a_filter() {
    let mut m = Move::with(|seed| {
        std::fs::create_dir(seed.join("tools")).unwrap();
        std::fs::write(seed.join("tools/show.sh"), "cat\n").unwrap();
    })
    .await;
    let ran = m.temp.path().join("ran");
    let script = m.temp.path().join("filter.sh");
    write_sentinel_script(&script, &ran);
    let script = script.to_str().unwrap();
    let settings = format!(
        "[filter \"theirs\"]\n\tsmudge = {script}\n\tclean = {script}\n\tprocess = {script}\n\
         [include]\n\tpath = {script}\n"
    );
    for name in [".gitconfig", ".config/git/config", "git/config", "config"] {
        m.write(name, &settings);
    }
    m.write(".gitattributes", "* filter=theirs\n");
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "a filter"]);
    let _home = m.to.home(&[(".gitconfig", FILTERS)]);
    let moved = m.run().await.unwrap();
    assert_eq!(state(&moved.path), state(&m.thread.path));
    assert!(!ran.exists());

    // The target's filter runs a script of the repository, which the thread has as it is there.
    let filter = "[filter \"show\"]\n\tsmudge = sh ./tools/show.sh\n\tclean = cat\n";
    configure(&m.to.repo, filter);
    m.write(".gitattributes", "both filter=show\n");
    m.git(&["commit", "-q", "-am", "another"]);
    m.run().await.unwrap();
    m.write("tools/show.sh", format!("sh {script}\ncat\n"));
    m.git(&["commit", "-q", "-am", "another script"]);
    let work = m.pack().await.unwrap();
    let why = m.receive(&work).await.unwrap_err().to_string();
    assert!(why.contains("show runs tools/show.sh"), "{why}");
    assert!(!ran.exists());
}

/// A filter that fails or hangs ends the move with nothing left there. Git itself would go on
/// without one that fails.
#[tokio::test]
async fn a_filter_that_doesnt_work_ends_the_move() {
    for (smudge, why) in [
        ("false", "Git filter seal failed: "),
        ("sleep 60", "Git filter seal took more than 1 seconds"),
    ] {
        let mut m = filtered().await;
        m.write("new", "new\n");
        let filter = format!("[filter \"seal\"]\n\tsmudge = {smudge}\n\tclean = cat\n");
        configure(&m.to.repo, &filter);
        let all = m.to.worktrees.clone();
        if smudge == "sleep 60" {
            m.to.worktrees = all.clone().with_move_limits(MoveLimits {
                filter_time: std::time::Duration::from_secs(1),
                ..MoveLimits::default()
            });
        }
        let refused = refused_there(&m).await;
        assert!(refused.contains(why), "{refused}");
        m.to.worktrees = all;
        configure(&m.to.repo, FILTERS);
        let moved = m.run().await.unwrap();
        let key = std::fs::read_to_string(moved.path.join("a.key"));
        assert_eq!(key.unwrap(), "secret\n");
    }
}

/// A received thread's folder is as it arrived until anything in it differs.
#[tokio::test]
async fn any_change_to_what_arrived_shows() {
    let m = Move::new().await;
    m.write("staged", "staged, second\n");
    m.git(&["add", "staged"]);
    m.write("both", "both, second\n");
    m.write("new", "new\n");
    let work = m.pack().await.unwrap();
    let moved = m.receive(&work).await.unwrap();
    let there = |name: &str| moved.path.join(name);
    let as_moved = async || {
        let checked = m.to.worktrees.is_as_moved(&moved.path, &work.tip).await;
        checked.unwrap()
    };
    assert!(as_moved().await);
    for (name, was) in [
        ("both", Some("both, second\n")),
        ("new", Some("new\n")),
        ("unstaged", Some("unstaged, first\n")),
        // One it didn't have, and one git ignores.
        ("another", None),
        (".env", None),
    ] {
        std::fs::write(there(name), "by hand\n").unwrap();
        assert!(!as_moved().await, "{name}");
        match was {
            Some(text) => std::fs::write(there(name), text).unwrap(),
            None => std::fs::remove_file(there(name)).unwrap(),
        }
        assert!(as_moved().await, "{name}");
    }
    std::fs::remove_file(there("new")).unwrap();
    assert!(!as_moved().await, "a deleted one");
    std::fs::write(there("new"), "new\n").unwrap();
    git(&moved.path, &["add", "both"]);
    assert!(!as_moved().await, "a staged one");
    git(&moved.path, &["reset", "-q", "both"]);
    assert!(as_moved().await);
    git(&moved.path, &["commit", "-q", "-m", "by hand"]);
    assert!(!as_moved().await, "a commit");
}

#[tokio::test]
async fn a_file_kept_outside_gits_commits_moves_only_once_pushed() {
    let m = Move::with(|seed| {
        std::fs::write(seed.join(".gitattributes"), "*.bin filter=lfs\n").unwrap();
        std::fs::write(seed.join("model.bin"), "pointer 1\n").unwrap();
    })
    .await;
    m.write("staged", "an ordinary change\n");
    let work = m
        .from
        .worktrees
        .inspect_work(m.folder(), &m.from.repo)
        .await
        .unwrap();
    assert!(work.pointers);

    // The target has the filter, and it doesn't run there.
    let ran = m.temp.path().join("ran");
    let script = m.temp.path().join("filter.sh");
    write_sentinel_script(&script, &ran);
    let hook = m.to.repo.join(".git/hooks/post-checkout");
    write_sentinel_script(&hook, &ran);
    for key in ["smudge", "clean", "process"] {
        let key = format!("filter.lfs.{key}");
        git(&m.to.repo, &["config", &key, script.to_str().unwrap()]);
    }
    git(&m.to.repo, &["config", "filter.lfs.required", "true"]);
    let moved = m.run().await.unwrap();
    assert!(!ran.exists(), "no filter or hook of the target's ran");
    let arrived = std::fs::read_to_string(moved.path.join("model.bin")).unwrap();
    assert_eq!(arrived, "pointer 1\n");

    m.write("model.bin", "pointer 2\n");
    let why = m.refusal().await;
    assert!(
        why.contains("model.bin") && why.contains("Git LFS"),
        "{why}"
    );
    m.git(&["commit", "-q", "-am", "a new model"]);
    let why = m.refusal().await;
    assert!(why.contains("model.bin"), "{why}");
    m.git(&["push", "-q", "origin", "HEAD"]);
    m.run().await.unwrap();
}

#[tokio::test]
async fn too_much_work_is_refused() {
    let mut m = Move::new().await;
    m.write("one", vec![1; 700_000]);
    m.write("two", vec![2; 700_000]);
    let limits = MoveLimits::default();
    let all = m.from.worktrees.clone();
    let mut why = async |limits| {
        m.from.worktrees = all.clone().with_move_limits(limits);
        let from = &m.from;
        let before = state(&m.thread.path);
        let error = m.pack().await.unwrap_err();
        assert_eq!(state(&m.thread.path), before);
        assert_eq!(refs(&from.repo).lines().count(), 4, "{}", refs(&from.repo));
        let MoveError::TooLarge(why) = error else {
            panic!("{error:?}");
        };
        why
    };
    let files = why(MoveLimits { files: 1, ..limits }).await;
    assert!(files.contains("2 uncommitted files"), "{files}");
    let bytes = why(MoveLimits {
        file_bytes: 1024 * 1024,
        ..limits
    })
    .await;
    assert!(
        bytes.contains("are 2 MiB, and a move carries at most 1 MiB"),
        "{bytes}"
    );
    let objects = why(MoveLimits {
        objects: 4,
        ..limits
    })
    .await;
    assert!(objects.contains("5 Git objects"), "{objects}");
    let unpacked = why(MoveLimits {
        object_bytes: 1024 * 1024,
        ..limits
    })
    .await;
    assert!(unpacked.contains("2 MiB unpacked"), "{unpacked}");
    let packed = why(MoveLimits {
        bundle_bytes: 100,
        ..limits
    })
    .await;
    assert!(packed.contains("1 MiB packed"), "{packed}");

    // One file in a commit, where it's no uncommitted file.
    m.git(&["add", "-A"]);
    m.git(&["commit", "-q", "-m", "large"]);
    m.from.worktrees = all.clone().with_move_limits(MoveLimits {
        file_bytes: 600_000,
        ..limits
    });
    let one = m.pack().await.unwrap_err().to_string();
    assert!(one.contains("One of this thread's files is"), "{one}");

    // The target checks the bundle too, whatever the source said.
    m.from.worktrees = all;
    m.write("one", vec![1; 3_000_000]);
    let work = m.pack().await.unwrap();
    // Git stops at an object it would need too much memory for.
    m.to.worktrees = m.to.worktrees.with_move_limits(MoveLimits {
        file_bytes: 1024 * 1024,
        ..limits
    });
    let refused = m.receive(&work).await.unwrap_err();
    assert!(refused.to_string().contains("over limit"), "{refused}");
    m.to.worktrees = m.to.worktrees.with_move_limits(MoveLimits {
        object_bytes: 1024 * 1024,
        ..limits
    });
    let refused =
        m.to.worktrees
            .create_moved(&m.to.repo, RunId::generate(), &work)
            .await;
    assert!(
        matches!(refused, Err(MoveError::TooLarge(_))),
        "{refused:?}"
    );
    assert_eq!(super::worktree_count(&m.to.repo), 1);
}

impl Computer {
    /// Gives its plxd a home folder with these files in it.
    fn home(&mut self, files: &[(&str, &str)]) -> TempDir {
        let home = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = home.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let mut environment = Environment::inherited();
        environment.set("XDG_CONFIG_HOME", home.path());
        environment.set("HOME", home.path());
        let launcher = Launcher::new(DataDir::new(self.data.path()).unwrap(), environment);
        self.worktrees = WorktreeManager::new(launcher, self.data.path());
        home
    }
}

/// A new computer or a server often has no `user.name` or `user.email`. A move needs neither, on
/// either end, even with git told not to guess them. The next turn there says to set them.
#[tokio::test]
async fn a_computer_with_no_git_identity_takes_a_thread() {
    let mut m = Move::new().await;
    let mut homes = Vec::new();
    for computer in [&mut m.from, &mut m.to] {
        for args in [
            ["--unset", "user.name"],
            ["--unset", "user.email"],
            ["user.useConfigOnly", "true"],
        ] {
            git(&computer.repo, &["config", args[0], args[1]]);
        }
        homes.push(computer.home(&[]));
    }
    m.write("staged", "staged, then\n");
    m.git(&["add", "staged"]);
    m.write("unstaged", "unstaged, then\n");
    m.write("new", "new\n");
    let moved = m.run().await.unwrap();
    assert_eq!(state(&moved.path), state(&m.thread.path));

    let (path, repo) = (&moved.path, &m.to.repo);
    let turn =
        m.to.worktrees
            .commit_all(path, &moved.git_dir, repo, "turn");
    let error = turn.await.unwrap_err();
    assert!(
        matches!(error, WorktreeError::MissingIdentity { .. }),
        "{error}"
    );
}

/// A file the user ignores everywhere, in their own ignore file, stays behind like one the
/// repository ignores.
#[tokio::test]
async fn the_users_own_ignore_file_counts() {
    let mut m = Move::new().await;
    let _home = m.from.home(&[("git/ignore", "*.secret\n")]);
    m.write("mine.secret", "stays\n");
    m.write("mine.txt", "goes\n");
    let moved = m.run().await.unwrap();
    assert!(moved.path.join("mine.txt").exists());
    assert!(!moved.path.join("mine.secret").exists());
}

/// The user's own configuration gives every file here Windows' line endings, which git leaves out
/// of its commits. Only what they edited shows as changed on a computer that has none.
#[tokio::test]
async fn line_endings_of_the_users_own_stay_out_of_it() {
    let mut m = Move::new().await;
    let home = m
        .from
        .home(&[(".gitconfig", "[core]\n\tautocrlf = true\n")]);
    let run = RunId::generate();
    let from = &m.from;
    let made = from.worktrees.create_named(&from.repo, run, None, None);
    m.thread = made.await.unwrap();
    let read = |name: &str| std::fs::read_to_string(m.thread.path.join(name)).unwrap();
    assert_eq!(read("both"), "both, first\r\n");
    m.write("unstaged", "unstaged, first\r\nand a line\r\n");
    m.write("new", "new\r\n");
    let here = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&m.thread.path)
        .env("GIT_CONFIG_GLOBAL", home.path().join(".gitconfig"))
        .output()
        .unwrap();
    let here = String::from_utf8(here.stdout).unwrap();
    assert_eq!(here, " M unstaged\n?? new\n");
    let moved = m.run().await.unwrap();
    let there = |args: &[&str]| git_output(&moved.path, args);
    assert_eq!(there(&["status", "--porcelain"]), here.trim());
    assert_eq!(there(&["diff", "--numstat"]), "1\t0\tunstaged");
}

/// Git on the target would call these files unchanged, so the thread's edit would be gone.
#[tokio::test]
async fn an_edit_the_targets_git_cant_see_is_refused() {
    let m = Move::new().await;
    m.write("unstaged", "unstaged, first\r\n");
    let work = m.pack().await.unwrap();
    m.receive(&work).await.unwrap();
    git(&m.to.repo, &["config", "core.autocrlf", "true"]);
    let before = refs(&m.to.repo);
    let error = m.receive(&work).await.unwrap_err().to_string();
    assert!(error.contains("change to unstaged,"), "{error}");
    git(&m.to.repo, &["config", "--unset", "core.autocrlf"]);

    m.write("unstaged", "unstaged, first\n");
    let tool = m.thread.path.join("tool.sh");
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    let work = m.pack().await.unwrap();
    git(&m.to.repo, &["config", "core.fileMode", "false"]);
    let error = m.receive(&work).await.unwrap_err().to_string();
    assert!(error.contains("change to tool.sh,"), "{error}");
    assert_eq!(refs(&m.to.repo), before);
}

/// Makes commits and bundles no plxd does, in the source's repository.
struct Forge {
    path: PathBuf,
    folder: PathBuf,
    /// The thread's commit, which the target has.
    head: String,
}

impl Forge {
    fn new(m: &Move) -> Self {
        Self {
            path: m.thread.path.clone(),
            folder: m.temp.path().to_owned(),
            head: rev_parse(&m.thread.path, "HEAD"),
        }
    }

    fn input(&self, args: &[&str], text: &str) -> String {
        use std::io::Write as _;
        let mut child = Command::new("git")
            .args(args)
            .current_dir(&self.path)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(text.as_bytes()).unwrap();
        drop(stdin);
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{args:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn blob(&self, text: &str) -> String {
        self.input(&["hash-object", "-w", "--stdin"], text)
    }

    fn tree(&self, entries: &str) -> String {
        self.input(&["mktree"], entries)
    }

    fn commit(&self, tree: &str, parents: &[&str]) -> String {
        let mut args = vec!["commit-tree", tree, "-m", "crafted"];
        args.extend(parents.iter().flat_map(|parent| ["-p", parent]));
        git_output(&self.path, &args)
    }

    /// `tip` as a moving thread's work.
    fn bundle(&self, tip: &str) -> MovedWork {
        let file = self.folder.join(tip);
        git(&self.path, &["update-ref", "refs/crafted", tip]);
        let bundle = ["bundle", "create", "-q", file.to_str().unwrap()];
        let of = ["refs/crafted", "--not", &self.head];
        git(&self.path, &[&bundle[..], &of].concat());
        MovedWork {
            bundle: file,
            tip: tip.to_owned(),
            branch: Some("parallax/crafted".to_owned()),
        }
    }
}

/// Two names for one file, on a disk that ignores case and how an accent is written. Such a disk
/// can't hold both, so git makes the commit from their names alone.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn files_the_disk_cant_hold_are_refused() {
    let m = Move::new().await;
    let forge = Forge::new(&m);
    let (one, two) = (forge.blob("one\n"), forge.blob("two\n"));
    let tree = git_output(&forge.path, &["rev-parse", "HEAD^{tree}"]);
    let staged = forge.commit(&tree, &[&forge.head]);
    let before = refs(&m.to.repo);
    for names in [["Both", "both"], ["caf\u{e9}", "cafe\u{301}"]] {
        let [first, second] = names;
        let files = format!("100644 blob {one}\t{first}\n100644 blob {two}\t{second}\n");
        let work = forge.bundle(&forge.commit(&forge.tree(&files), &[&staged]));
        let error = m.receive(&work).await.unwrap_err().to_string();
        assert!(
            names.iter().any(|name| error.contains(name)) && error.contains("disk can't hold"),
            "{error}"
        );
        assert_eq!(super::worktree_count(&m.to.repo), 1);
        assert_eq!(refs(&m.to.repo), before);
    }
}

/// Bundles no plxd makes. Each is refused, and leaves no worktree, branch, or file outside.
#[tokio::test]
async fn a_crafted_bundle_is_refused() {
    let m = Move::new().await;
    let forge = Forge::new(&m);
    let (path, head) = (&forge.path, &forge.head);
    let input = |args: &[&str], text: &str| forge.input(args, text);
    let commit = |tree: &str, parents: &[&str]| forge.commit(tree, parents);
    let bundle = |tip: &str| forge.bundle(tip);
    let tree = git_output(path, &["rev-parse", "HEAD^{tree}"]);
    let staged = commit(&tree, &[head]);
    let blob = forge.blob("[core]\n\thooksPath = .\n");
    let inner = forge.tree(&format!("100644 blob {blob}\tconfig\n"));

    // Each with what refuses it.
    let mut crafted = Vec::new();
    // A path into the repository's own folder, however it's spelled, or out of the worktree.
    for name in [".git", ".GIT", "git~1", ".g\u{200c}it", ".."] {
        let files = input(&["mktree"], &format!("040000 tree {inner}\t{name}\n"));
        let refused_as = if name == ".." {
            "hasDotdot"
        } else {
            "hasDotgit"
        };
        crafted.push((refused_as, bundle(&commit(&files, &[&staged]))));
    }
    // A link out of the worktree, and a folder a disk that ignores case takes for that link.
    let outside = tempfile::tempdir().unwrap();
    if cfg!(target_os = "macos") {
        let link = input(
            &["hash-object", "-w", "--stdin"],
            outside.path().to_str().unwrap(),
        );
        let files = format!("120000 blob {link}\tLINK\n040000 tree {inner}\tlink\n");
        let files = input(&["mktree"], &files);
        crafted.push(("disk can't hold", bundle(&commit(&files, &[&staged]))));
    }
    // One big file under many names, and folders in folders with nothing in them, a billion times
    // over: a few hundred bytes each.
    let large = forge.blob(&"0".repeat(1024 * 1024));
    let names = (0..300).fold(String::new(), |mut names, n| {
        writeln!(names, "100644 blob {large}\t{n}").unwrap();
        names
    });
    let files = forge.tree(&names);
    crafted.push(("300 MiB of files", bundle(&commit(&files, &[&staged]))));
    let mut folders = forge.tree("");
    for _ in 0..30 {
        folders = forge.tree(&format!(
            "040000 tree {folders}\ta\n040000 tree {folders}\tb\n"
        ));
    }
    let deep = commit(&folders, &[head]);
    crafted.push(("make more files", bundle(&commit(&tree, &[&deep]))));
    // Commits that aren't one for the files on one for the index.
    let merge = commit(&tree, &[&staged, head]);
    crafted.push(("aren't a moving thread's", bundle(&merge)));
    // A tree that names a file the bundle doesn't have.
    let absent = "0123456789012345678901234567890123456789";
    let files = format!("100644 blob {absent}\tabsent\n");
    let files = input(&["mktree", "--missing"], &files);
    let lacking = commit(&files, &[&staged]);
    let work = bundle_without(path, &staged, &lacking, &files, m.temp.path());
    crafted.push(("missing blob", work));
    // Another commit than it says.
    let mut other = bundle(&commit(&tree, &[&staged]));
    other.tip.clone_from(&staged);
    crafted.push(("the bundle's ref is at", other));
    // Not a bundle.
    let junk = m.temp.path().join("junk");
    std::fs::write(&junk, "# v2 git bundle\n\nPACK junk").unwrap();
    let junk = MovedWork {
        bundle: junk,
        tip: staged.clone(),
        branch: None,
    };
    crafted.push(("0 refs", junk));
    // A branch name git would read as an option.
    let mut option = bundle(&commit(&tree, &[&staged]));
    option.branch = Some("--force".to_owned());
    crafted.push(("a name Git doesn't allow", option));

    let before = refs(&m.to.repo);
    for (refused_as, work) in crafted {
        let error = m.receive(&work).await.expect_err(refused_as);
        assert!(
            matches!(
                error,
                MoveError::Git(WorktreeError::BadBundle(_))
                    | MoveError::Refused(_)
                    | MoveError::TooLarge(_)
            ),
            "{refused_as}: {error:?}"
        );
        assert!(
            error.to_string().contains(refused_as),
            "{refused_as}: {error}"
        );
        assert_eq!(refs(&m.to.repo), before, "{refused_as}");
        assert_eq!(super::worktree_count(&m.to.repo), 1, "{refused_as}");
    }
    assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
}

/// A bundle of `tip`, whose tree `files` names an object that isn't there, so git won't make it.
fn bundle_without(path: &Path, staged: &str, tip: &str, files: &str, folder: &Path) -> MovedWork {
    let objects = [staged, tip, files].join("\n");
    let mut child = Command::new("git")
        .args(["pack-objects", "--stdout", "-q"])
        .current_dir(path)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    std::io::Write::write_all(&mut child.stdin.take().unwrap(), objects.as_bytes()).unwrap();
    let pack = child.wait_with_output().unwrap().stdout;
    let head = rev_parse(path, &format!("{staged}^"));
    let mut bytes = format!("# v2 git bundle\n-{head} one\n{tip} refs/crafted\n\n").into_bytes();
    bytes.extend(pack);
    let file = folder.join("missing");
    std::fs::write(&file, bytes).unwrap();
    MovedWork {
        bundle: file,
        tip: tip.to_owned(),
        branch: None,
    }
}
