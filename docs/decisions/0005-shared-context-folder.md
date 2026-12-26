# 0005: Shared context is a daemon-owned folder outside the repo

- Status: accepted; the context watcher's backend on Linux and Windows (inotify, `ReadDirectoryChangesW`) is in [0023](0023-cross-platform.md); memory's files, and who writes them, are in [0044](0044-project-memory.md); for the You scope, "the host's version wins" is superseded by [0082](0082-you-memory-across-machines.md), where no host is the source of truth
- Date: 2026-09-23
- Issue: #16

## Context

Shared context is a folder of Markdown files that every agent reads and writes: research, test instructions, and the user's preferences. The plan asked whether it syncs as git commits in the project repo or as a separate folder that the daemon copies. Ryan chose the separate folder: `plxd` owns it on the host, copies it to other machines, and never commits it to git (#16). Everything else under Decision is a default chosen in #30, not Ryan's call.

## Decision

- Each project's shared context lives in a folder owned by `plxd` on the host, outside the project's git repo, under Parallax's application data directory.
- The copy on the host is the source of truth. Other machines, such as the MacBook running a local agent (M5), get a mirror that `plxd` keeps in sync over its existing connection to that machine.
- Agents find the folder through a path `plxd` gives them when they start: in their prompt and, for vendor CLIs, as an extra allowed directory. They never search for it in the worktree.
- Two machines can change the same file before a sync. When that happens, the host's version wins, and the other version is kept next to it as a conflict copy, so no agent's notes are lost across machines. On the host itself, agents share one folder and simultaneous writes to the same file are last-writer-wins, so agents should add new files rather than rewrite shared ones.

## Consequences

- Agent notes stay out of the user's git history and out of PR diffs.
- The folder is not versioned by git, so `plxd` is responsible for backups and history, if we want them.
- Amended 2026-10-23 (PLX-941): the folder also holds `artifacts/<thread>/`, files of any type that `plxd` copies there when a Project's child presents them with `present_files`, so screenshots and reports outlive the child's worktree. Markdown and text stay under 1 MiB a file and 20 MiB a folder. `history/`, `artifacts/`, and `.versions/` count apart from that, under 2 GiB a Project, and `plxd` deletes the oldest artifacts to stay under it, with a Needs you inbox item. Clients read any file in slices with `context/readBytes`, behind `projectArtifacts`.
- Amended 2026-12-25: an orchestrator shows these saved copies in its own chat with `present_files`, by their paths under `artifacts/`. `agent/file`'s `working` side serves them for the orchestrator's own run, so the app draws and downloads them as any thread's files, with no change to the protocol. It serves nothing else in the folder, no other orchestrator's, and never through a symlink. A file from the orchestrator's own worktree, which is cleaned before each CLI process, is copied into `artifacts/<its run>/` first.
- M3 builds the host side (read and write from a worktree). M5 builds the mirror and the sync back to the host.
