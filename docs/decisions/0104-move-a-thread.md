# 0104: Move a thread to another computer

- Status: accepted; amends [0101](0101-agents-work-across-computers.md) ("Existing threads stay put"), and builds on [0050](0050-fork-a-thread.md) and PLX-1143's Remote Control move
- Date: 2026-11-12, amended 2026-12-30 (PLX-1992): a thread takes its uncommitted and unpushed work along, as a Git bundle, and nothing is pushed
- Issue: PLX-1538, PLX-1992

## Context

Ryan wants to start a thread on one computer and later continue it from another. A thread lives on the plxd that started it: its log, its CLI session, and its worktree. 0101 lets an agent start new work elsewhere, but an existing thread can't leave. PLX-1143 moves only a Claude Remote Control thread, whose session already runs on the other computer.

## Decision

- **The app moves it,** since it's connected to both computers and the user is there to ask. No `agentWork` or peer session is needed, so it works with any computer the app reaches.
- **`thread/export`** on the source returns the thread's prompt, title, backend, options, and transcript, cut as a fork at its latest turn (0050). It refuses a running thread. Past 6 MiB it leaves out the oldest events, so it and `thread/receive` stay under the 8 MiB frame limit.
- **`thread/receive`** on the target makes it a thread shaped as an import (PLX-881): the copied transcript, no CLI until the first follow-up, which tells a new session the conversation (0014). Its run id comes from the exported one, so a retry returns the same thread.
- **Code moves in a Git bundle** (PLX-1992), so uncommitted changes and unpushed commits come along and nothing reaches `origin`. See [below](#the-threads-work). This needs the `threadMoveWork` capability on both ends.
- **With an older plxd on either end, code moves through `origin`,** as 0101's delegation does. A thread in a repository refuses uncommitted changes. The target finds its copy of the repository with `repo/match`, so a missing one refuses before anything is pushed, then the source pushes its branch with `agent/push` and the target fetches it with `repo/fetchBase`. The move stops unless the fetched commit is the one the source pushed, since a failed fetch keeps what was fetched last. The moved thread works in a new worktree from `origin/<branch>`. A thread with no repo moves only its conversation, not its files. The dialog says either beside the computer.
- **The source is archived** once the target has the thread, and only while it's still what was packed. `thread/export` and `thread/receive` are behind the `threadMove` capability.

## The thread's work

A move brings everything, or it's refused with the name of what it can't bring, or the dialog says what stays before anything moves.

1. **`thread/inspectWork`** on the source checks that the work can move, names commits in its history, and says what goes along untracked and what stays. It changes nothing. The dialog lists the new files Git doesn't track yet, since one of them can be a secret nobody ignored.
2. **`repo/match`** finds the target's copy of the repository. When there's none, the app offers to clone it, after a trial pack has shown the work isn't too large. The clone is `repo/clone`, as New Thread uses.
3. **`repo/hasCommits`** on the target says which of those commits it has, and fetches `origin` first when it lacks one that was pushed.
4. **`thread/packWork`** on the source bundles everything else. In an index of its own it makes two commits on top of the thread's: one whose tree is what's staged, and one whose tree is the files. The thread's folder, index, and branch aren't touched. The same work always makes the same commits.
5. **The app copies the bundle** in 1 MiB chunks with 0057's `bundle/read` and `bundle/write`.
6. **`thread/receive`** on the target adds the bundle's objects, makes a worktree at the thread's own commit, writes the files from the last commit, and resets the index to the one before it. The two commits belong to no branch afterward. It then checks that its disk holds every file and that its Git sees the same changes, and copies the conversation. Only when all of that worked does it answer. A failure removes the worktree and its branch.
7. **`thread/finishMove`** on the source archives the thread if packing it again would make the same commits, on the same branch, at the same turn, with nothing running or waiting. The run's actor checks and archives in one step, so no message comes between. Otherwise the thread stays, **`thread/undoMove`** deletes the copy on the target, and the dialog offers to try again. A copy that has gone on, or whose commit, staged state, or files aren't what arrived, stays too, and the dialog says where it is.

Nothing blocks the thread during a move. A block would have to be lifted when the app quits or `plxd` restarts halfway, and comparing at the end needs no such state. An app that loses the connection during `thread/finishMove` can't know whether the thread was archived, so it leaves the copy: the thread is then on both computers, never on neither.

A thread with no repo moves its files the same way, with nothing left out of the bundle.

**A retry** copies the bundle again and finds the thread an earlier try made. With work, the run id comes from the exported thread and the last commit, so a thread that changed since is a new one there, not the old one again. If the target's `plxd` died partway, a note beside the unfinished worktree says which branch it made, and the next try removes both and starts over. If it died before the conversation was copied, the next try copies it.

**The branch** is always a new one on the target, so no branch that is there is moved, and deleting the moved thread deletes only its own. It keeps its name if that is free, and gets a short id after it if not. If the target's branch of that name has commits the thread lacks and no folder has it checked out, the move is refused. A thread on the default branch of either computer, or on none, gets a new `parallax/` branch.

**What the target checks.** The bundle comes from another computer. `plxd` checks its size and SHA-256, then runs `git index-pack --fsck-objects`, which refuses paths into `.git` and `..`, and then its commits' shape, that every object is there, their unpacked size, and how many files they make and how large those are. No hook or filter runs as the files are written and checked.

**Filters.** A repository can have Git filters, such as nbstripout, which leaves output out of a commit, or git-crypt, which encrypts a file on its way into one. Once everything has been written and checked without them, its committed files go through the target's own filters, as in an ordinary checkout there:

- Only a filter's `smudge` command runs, which writes a file to the disk. Its `clean` command, which puts one in a commit, never runs during a move, or when `thread/undoMove` looks for changes. For that, `plxd` keeps a hash of each filtered file as it was written.
- A filter's command comes only from the target's own Git configuration. A `.gitattributes` that arrives picks a filter by its name, and does nothing when the target has none of that name.
- A filter whose command names a file in the repository runs only if the thread has the same version of that file as the target's own checkout.
- Every filter that wasn't checked for this move is off, and Git LFS's always is.
- A file with uncommitted changes never goes through one. When a filter on either computer covers such a file, the move is refused.
- The move is refused when a filter fails or takes longer than 2 minutes.

**File modes.** Git keeps only whether a file runs. An uncommitted file that only its owner can use stays that way: the last commit's message lists such files, and the target sets their modes.

**Line endings** move as Git sees them. The source packs with the user's own `core.autocrlf` and `core.eol`, and each computer's Git writes the endings it's set up for, so `git status` and `git diff` say the same on both. A change that is only line endings or a file mode can be invisible to the target's Git, and is then refused.

**What stays behind.** The dialog names the first five, each only when there is some, except ignored files, which it can't count.

- Files Git ignores, by the repository's rules or the user's own ignore file.
- The contents of Git LFS files. They arrive as pointers, and `git lfs pull` gets them.
- What another filter leaves out of a commit, such as a notebook's output.
- Pictures in the conversation.
- The oldest part of a conversation past 6 MiB.
- A submodule's files, as in any new worktree.
- The mark that `git add --intent-to-add` leaves. The file arrives untracked.
- Stashes, and the thread's other local branches and tags. They're the repository's, not the thread's.
- Empty folders, which Git doesn't keep, and sockets and pipes.
- The thread's linked pull requests and terminals, and its place in a Project or group.

**What is refused,** before anything changes on either computer, with what to do:

- A thread that's running, has a background task or a message waiting, resumes by itself after a usage limit, or shares its folder with one that's running.
- No commit yet, a merge, rebase, cherry-pick, or bisect under way, or a conflict.
- A changed submodule, one at a version that isn't pushed, or a repository inside the folder.
- An edited file that Git was told to overlook (`skip-worktree`, `assume-unchanged`), and a file or folder `plxd` can't read.
- A Git LFS file with changes that aren't pushed, and one with uncommitted changes that goes through another filter.
- A target branch with commits the thread lacks.
- More than 20,000 uncommitted files, 256 MiB of them or in one file, 200,000 Git objects, 1 GiB unpacked, or a 64 MiB bundle.

The target refuses a file its disk can't hold, as when two names differ only by case or by how an accent is written, and a filter the rules above refuse. It removes what it made.

## Rejected

| Option | Why not |
| --- | --- |
| Copying the CLI's session file | Each CLI stores sessions its own way, and Claude Code's are keyed by the working folder's path, which differs on the other computer. A handoff works for every provider. |
| plxd moves it through a peer session | It needs `agentWork` on the target. The app is already connected to both. |
| Pushing the branch, as this record first chose | It can't carry uncommitted changes, and it shows unfinished work to everyone with access to `origin`. Bundles were rejected then because `bundle/apply` writes to a run that's already on the target. `thread/receive` now takes a bundle and makes the run, so that reason is gone. |
| Committing the changes on the thread's branch and undoing it there | It changes the source, and a move that fails halfway leaves a commit the user didn't make. |
| A patch or an archive of the changed files | Both lose something: a patch has no staged state of its own, and an archive has no deletions or modes on Windows. Git would still have to carry the commits. |
| Moving the target's branch of the same name forward | Undoing a failed move, or deleting the moved thread, would then have to put back or keep a branch the target had. |
| Refusing every repository with a filter, or never running one on the target | Such a thread could move before, once it was committed. Without the filter, git-crypt's files would arrive encrypted. |
| Carrying files Git was told to overlook | The mark is this computer's own setting, and committing the file over it would show an edit the user hid. |

## Consequences

- The moved thread's first message starts a new session, so it keeps what was said but not the CLI's own context, as a fork onto another provider does.
- With an older plxd on either end, moving a thread in a repository pushes its branch to `origin`.
- The repository needs an `origin`, which is how the target finds or clones it.
- The source keeps its archived thread and its worktree, so its work is there twice until the thread is deleted.
