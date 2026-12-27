---
title: Board and shared files
description: The orchestrator's status board, and the files it and its subagents share outside your repository.
sources: [daemon/src/board.rs, daemon/src/context/mod.rs, daemon/src/context/history.rs, daemon/src/mcp/board.rs, daemon/src/mcp/thread.rs, apps/desktop/src/renderer/OrchestratorHome.tsx]
---

Every orchestrator has a shared folder. It holds the board, the brief, memory, and any notes the orchestrator writes. The folder is outside your repository, in Parallax's data folder on the orchestrator's computer, so nothing in it is ever committed.

Its subagents read from the same folder. That's how a finding by one reaches another that never saw the first one's chat.

## The board

The board is a short list of work, shown as **Plan** in the [Orchestrator tab](/docs/orchestrators/inbox). It has three sections:

| Section | What goes there |
| --- | --- |
| Now | Work under way |
| Next | What's planned |
| Risks | Blockers and open questions |

Each item is one line and can link to its threads, a pull request, and files. The orchestrator adds, changes, and completes items one at a time as the plan changes. You read the board. To change it, tell the orchestrator.

A finished item stays for seven days, then moves to `archived.md` in the same folder. An item's text can be up to 2 KiB, and it can link up to 20 threads and 20 files.

## Other files

The **Context** card in the Orchestrator tab lists every shared file, and clicking one opens it. The [Knowledge](/docs/orchestrators/memory) tab shows the ones you'd most want to read or edit.

| File or folder | What it holds | Who writes it |
| --- | --- | --- |
| `brief.md` | The goal, scope, and constraints | Only you |
| `notes.md` | The board | Parallax, from the board's items |
| `archived.md` | Finished board items older than seven days | Parallax |
| `memory/` | Preferences, conventions, decisions, and gotchas | You, the orchestrator, and proposals you accept |
| `knowledge/` | Longer documents, such as findings a later task needs | The orchestrator |
| `history/` | One file for each subagent that ended: its task and its result | Parallax |
| `proposals/` | Changes to memory that wait for a decision | Agents |

The `history` files are how an orchestrator can look up what an old subagent did, long after its session ended.

## Limits

- Files are Markdown or plain text: `.md`, `.markdown`, or `.txt`.
- One file can be up to 1 MiB.
- All shared files together can be up to 20 MiB, not counting `history/`.
- `history/` and the old versions Parallax keeps of changed files can take up to 2 GiB together.

## When the orchestrator is deleted

The shared folder is deleted with it. Copy out anything you want to keep, or promote a memory entry to the repository or to you first. See [Move an entry to a wider scope](/docs/orchestrators/memory#move-an-entry-to-a-wider-scope).
