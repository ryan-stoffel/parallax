# 0111: The sidebar collapses to a rail of pinned orchestrators, and one dialog creates one

- Status: accepted; amends [0093](0093-orchestrator-threads-and-projects.md)'s New thread picker, and [0094](0094-sidebar-modes-drafts-pins.md)'s sidebar, which could only show or hide
- Date: 2026-12-23
- Issue: PLX-1764

## Context

On 2026-12-23 Ryan asked for a second collapsed sidebar: narrow, with only the icons of his pinned orchestrator threads, New thread at the top, his picture at the bottom, and an easy way to the rest of his threads. He pointed to Claude's sidebar of project icons.

He also asked for less work to create an orchestrator thread, and for the questions Claude's New project asks: a name and icon, what to work on, and context. Creating one took a picker, a repository, then a second dialog that asked neither of the last two.

## Decision

### The sidebar has three views

| View | What shows |
| --- | --- |
| Full | The sidebar as it was, in Inbox or Traditional |
| Icon rail | 52 px of icons |
| Hidden | Nothing. The window's edge still peeks it |

The view is the app's, kept as `parallax.sidebarView`. The toggle and Mod+S go between full and the collapsed view last chosen, so someone who only ever hides the sidebar sees no change. Resting on the toggle, a right-click, or Down on it lists all three. Dragging the sidebar's edge under 160 px also makes it the rail, and dragging the rail's edge out makes it full.

The rail holds, from the top:

- **New thread.**
- **The pinned orchestrator threads**, by icon. Resting on one names it and says its repo and status. A dot says it needs the user, failed, or is done, and a ring that it's working. A drag, or Alt with Up or Down, moves one, and the order is the full sidebar's own (`pinLayout`). Other pinned threads have no icon of their own, so they aren't here.
- Under a short rule, **the lists of everything else**: All threads, Working, Snoozed, and Archived, the last three only when they hold something. Each opens the sidebar's own list in a flyout, with search and every row action.
- **The account's picture.**

The window's title bar runs across the top of the rail, so the traffic lights keep their place and the rail starts under them.

### One dialog starts both kinds of thread

New thread's picker keeps its Thread side. Its Orchestrator side is now the form itself, where it used to list repositories and hand off to the add palette:

- Name, with the icon button in the field. It starts as the repository's name, selected.
- What do you want to work on? Optional.
- Context: files or whole folders, picked or dropped. Optional.
- Workspace, Autonomy, and Full access, as three rows with their defaults filled in.

The Workspace starts as the repository last used, so Mod+Shift+O then Enter creates one. The draft stays through a switch to Thread and through closing the dialog, until it's created or cancelled. The add palette only adds repositories and Projects now, and opens over this dialog when the Workspace menu asks for one.

### What to work on is the brief, and files go in the context folder

What the user writes is saved as the orchestrator's `brief.md` ([0043](0043-project-inbox-and-autonomy.md)), which already is where its goal belongs. An orchestrator now has its brief in its system prompt, and each thread it starts has it in its first message.

Files need two methods, behind `orchestratorFiles`:

| Method | What it does |
| --- | --- |
| `context/addFile` | Copies a file `host/upload` saved into the orchestrator's `files/`, at a path the client picks |
| `context/removeFile` | Deletes one from `files/` |

plxd refuses a path outside `files/`, a hidden name, and a file over 256 MiB. The agents are told the files' names and where they are, not their contents.

Creating is still one `orchestrator/create`, and the brief and files follow it. If one of those fails, the orchestrator stays, and the form says what's missing and offers to try again.

## Rejected

| Option | Why not |
| --- | --- |
| Every pinned thread on the rail | Most threads have no icon of their own, so several from one repo would look the same. |
| The rail in place of hiding | Some want the whole window, and hiding is what Mod+S has always done. |
| A chevron beside the toggle for its menu | The header has no room for it beside the traffic lights, the name, and history. |
| Sending what to work on as the first message | It would be read once. The brief is read by every thread, and the user can edit it later. |
| The goal and files as `orchestrator/create` params | A large upload would hold up the create, and a retry would send the files again. |

## Consequences

- The app opens with the sidebar as it was left. It used to start in full every time.
- An orchestrator's first turn costs a little more, by the length of its brief and a list of file names.
- A folder is limited to 500 files at a time, so a dropped source tree is refused rather than sent.
