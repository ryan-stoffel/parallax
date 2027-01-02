//! A repository's branches, for `repo/refs`, and switching the user's checkout to one before a
//! Current checkout thread starts (`thread/start`'s `checkoutRef`).

use std::path::Path;

use parallax_protocol::RepoRef;

use super::review::z_tokens;
use super::{NO_TRANSPORT, RunFolder, WorktreeError, WorktreeManager};

impl WorktreeManager {
    /// The local and remote-tracking branches of `repo_path`'s repository, from one
    /// `git for-each-ref`: the default branch first, then the most recently committed first.
    /// `origin/HEAD` names the default branch and isn't listed itself.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::NotAGitRepo`], or [`WorktreeError::GitFailed`],
    /// [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn refs(&self, repo_path: &Path) -> Result<Vec<RepoRef>, WorktreeError> {
        let repo_root = self.repo_root(repo_path).await?;
        // A ref name has no spaces, so a space ends every field but the last, a worktree's path.
        let output = self
            .run_git_ok(
                &repo_root,
                &[
                    NO_TRANSPORT[0],
                    NO_TRANSPORT[1],
                    NO_TRANSPORT[2],
                    NO_TRANSPORT[3],
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--format=%(HEAD)%(refname) %(symref) %(worktreepath)",
                    "refs/heads",
                    "refs/remotes",
                ],
            )
            .await?;
        Ok(parse_refs(&output))
    }

    /// Switches `repo_path`'s checkout to `reference` with `git switch`, never forced: git refuses
    /// rather than overwrite local changes or take a branch another worktree has out. A
    /// remote-tracking ref such as `origin/foo` switches to the local `foo`, made to track it
    /// when missing. Switching to the branch already out changes nothing.
    ///
    /// A file git doesn't track is refused first, by [`Self::files_in_the_way`]: by default git
    /// overwrites an ignored one without a word, and in a sparse checkout any, with a warning at
    /// most. `--no-overwrite-ignore` is for one made since that check, which git then refuses
    /// unless the checkout is sparse.
    ///
    /// Submodules aren't covered. Where `reference` has a file and this branch a submodule, git
    /// removes the submodule's folder with all it holds, edited and untracked files included. With
    /// the user's own `submodule.recurse` it overwrites untracked files inside one. And in a sparse
    /// checkout it overwrites a file where either branch has a submodule.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::NoSuchBranch`], also when there is no local one and several remotes have
    /// one of that name, [`WorktreeError::FilesInTheWay`], [`WorktreeError::LocalChanges`],
    /// [`WorktreeError::GitFailed`] with git's reason when it refuses otherwise, or
    /// [`WorktreeError::NotAGitRepo`], [`WorktreeError::Timeout`], or [`WorktreeError::Spawn`].
    pub async fn switch(&self, repo_path: &Path, reference: &str) -> Result<(), WorktreeError> {
        let repo_root = self.repo_root(repo_path).await?;
        let _guard = self.lock_repo(&repo_root).await;
        let root = repo_root.as_path();
        let mut args = vec!["switch", "--no-overwrite-ignore"];
        let mut target = format!("refs/heads/{reference}");
        // ponytail: the local name is what follows the first slash, so a remote whose name has a
        // slash maps wrong; read the remote's fetch refspec if one turns up.
        if self.has_ref(root, &target).await? {
            args.push(reference);
        } else if self
            .has_ref(root, &format!("refs/remotes/{reference}"))
            .await?
            && let Some((_, local)) = reference.split_once('/')
        {
            target = format!("refs/heads/{local}");
            if self.has_ref(root, &target).await? {
                args.push(local);
            } else {
                // In full, since a tag can have the short name too.
                target = format!("refs/remotes/{reference}");
                args.extend(["--track", &target]);
            }
        } else {
            // Git would look for a remote's branch of that name by rules of its own, and could take
            // another than the one checked below.
            let pattern = format!("refs/remotes/*/{reference}");
            let find = ["for-each-ref", "--format=%(refname)", &pattern];
            let found = self.run_git_ok(root, &find).await?;
            let [only] = found.lines().collect::<Vec<_>>()[..] else {
                return Err(WorktreeError::NoSuchBranch(reference.to_owned()));
            };
            only.clone_into(&mut target);
            args.extend(["-c", reference, "--track", &target]);
        }
        let in_the_way = self.files_in_the_way(root, &target).await?;
        if !in_the_way.is_empty() {
            return Err(WorktreeError::FilesInTheWay(in_the_way));
        }
        let mut spec = self.git_spec(root, &args);
        // What git says is read below. This sets the language alone, and not the locale, which the
        // user's own filters run with too.
        spec.inject.set("LANGUAGE", "en");
        // A switch rewrites the working tree, which can take as long as Accept's checkout.
        let switched = self
            .exec_output(&spec, root, &args, self.merge_timeout)
            .await?;
        // Git lists the files below that line, each after a tab.
        let lines = switched.exit.stderr_tail.lines();
        let changed: Vec<String> = lines
            .skip_while(|line| !line.contains("Your local changes"))
            .skip(1)
            .map_while(|line| line.strip_prefix('\t').map(str::to_owned))
            .collect();
        if !switched.success() && !changed.is_empty() {
            return Err(WorktreeError::LocalChanges(changed));
        }
        switched.ok(root, &args).map(drop)
    }

    /// The files git doesn't track in the checkout at `root` that are where a switch to the branch
    /// `target`, a full ref name, adds or removes one. Also one outside a sparse checkout's own set,
    /// which the switch would turn into a change to the branch's file.
    async fn files_in_the_way(
        &self,
        root: &Path,
        target: &str,
    ) -> Result<Vec<String>, WorktreeError> {
        let mut head = "HEAD".to_owned();
        if !self.has_ref(root, &head).await? {
            // With no commit yet, the empty tree.
            let empty = ["hash-object", "-t", "tree", "--stdin"];
            head = self.run_git_ok(root, &empty).await?;
        }
        let changed = ["diff-tree", "-r", "--name-only", "-z", "--no-renames"];
        // Not submodules: a switch leaves one's folder behind, untracked, and takes it up again.
        let only = ["--diff-filter=AD", "--ignore-submodules=all"];
        let changed = [&changed[..], &only, &[head.trim(), target, "--"]].concat();
        let changed = self.run_git_ok(root, &changed).await?;
        self.ignored_in_the_way(RunFolder::Checkout(root), true, z_tokens(&changed))
            .await
    }

    /// The path of every file on `branch` of `repo_path`'s repository, from `git ls-tree`, for
    /// the stale memory check (0044). `branch` is a local branch or a remote-tracking one such as
    /// `origin/main`, resolved to its commit as `fetch_base` resolves a base. A path with a
    /// character git quotes comes back quoted.
    ///
    /// # Errors
    ///
    /// [`WorktreeError::NotAGitRepo`], [`WorktreeError::UnknownRevision`] when there is no such
    /// branch, [`WorktreeError::GitFailed`], [`WorktreeError::Timeout`], or
    /// [`WorktreeError::Spawn`].
    pub async fn branch_files(
        &self,
        repo_path: &Path,
        branch: &str,
    ) -> Result<Vec<String>, WorktreeError> {
        let repo_root = self.repo_root(repo_path).await?;
        let commit = self.resolve_commit(&repo_root, branch).await?;
        let args = ["ls-tree", "-r", "--name-only", "--full-tree", &commit];
        let output = self.run_git_ok(&repo_root, &args).await?;
        Ok(output.lines().map(str::to_owned).collect())
    }

    /// Whether `repo_root`'s repository has a remote named `name`.
    pub(super) async fn has_remote(
        &self,
        repo_root: &Path,
        name: &str,
    ) -> Result<bool, WorktreeError> {
        let output = self.run_git_ok(repo_root, &["remote"]).await?;
        Ok(output.lines().any(|remote| remote == name))
    }

    /// Whether `name`, a full ref name, exists in `repo_root`.
    pub(super) async fn has_ref(
        &self,
        repo_root: &Path,
        name: &str,
    ) -> Result<bool, WorktreeError> {
        let args = ["show-ref", "--verify", "--quiet", name];
        Ok(self.run_git(repo_root, &args).await?.success())
    }
}

/// Parses `for-each-ref`'s `%(HEAD)%(refname) %(symref) %(worktreepath)` lines, in their order,
/// with the default branch moved first.
fn parse_refs(output: &str) -> Vec<RepoRef> {
    let mut default = None;
    let mut refs = Vec::new();
    for line in output.lines() {
        let Some((head, rest)) = line.split_at_checked(1) else {
            continue;
        };
        let mut fields = rest.splitn(3, ' ');
        let (Some(full), Some(symref)) = (fields.next(), fields.next()) else {
            continue;
        };
        let checked_out = !fields.next().unwrap_or_default().is_empty();
        let (name, remote) = if let Some(name) = full.strip_prefix("refs/heads/") {
            (name, false)
        } else if let Some(name) = full.strip_prefix("refs/remotes/") {
            // A remote's HEAD only points at its default branch.
            if !symref.is_empty() {
                if name == "origin/HEAD" {
                    default = symref.strip_prefix("refs/remotes/");
                }
                continue;
            }
            (name, true)
        } else {
            continue;
        };
        let current = head == "*";
        refs.push(RepoRef {
            name: name.to_owned(),
            remote,
            default: false,
            current,
            worktree: checked_out && !current,
        });
    }
    // The local branch of `origin/HEAD`'s, or the remote-tracking one when there is none.
    let local = default
        .and_then(|remote| remote.split_once('/'))
        .map(|(_, local)| local);
    let found = refs
        .iter()
        .position(|r| !r.remote && Some(r.name.as_str()) == local)
        .or_else(|| refs.iter().position(|r| Some(r.name.as_str()) == default));
    if let Some(i) = found {
        let mut first = refs.remove(i);
        first.default = true;
        refs.insert(0, first);
    }
    refs
}
