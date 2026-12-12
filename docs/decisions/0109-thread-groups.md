# 0109: Thread groups live in plxd, list under the pins, and agents manage them

- Status: accepted; amends [0087](0087-sidebar-rows-no-areas-or-folders.md), which removed the pinned folders, and [0094](0094-sidebar-modes-drafts-pins.md)'s order of the sidebar's sections
- Date: 2026-12-09
- Issue: PLX-1681

## Context

On 2026-12-09 Ryan asked for groups of threads in the sidebar, as T3 Code has: name a group, rename it, drag threads into it and groups among each other, and have the agents on his computer manage the groups for him. He asked for a better icon and better behavior than T3's.

Parallax had two things close to this, and dropped both. [0075](0075-arc-sidebar.md)'s pinned folders lived in the app's `localStorage`, so no agent or other client could see them, and [0087](0087-sidebar-rows-no-areas-or-folders.md) removed them along with [0073](0073-areas.md)'s areas. Today's sidebar groups threads only by what they already are: a repo, a day, or a Project ([0094](0094-sidebar-modes-drafts-pins.md)).

## Decision

### plxd keeps them

A thread group is a name and an ordered list of threads, kept per computer in plxd's store behind the `threadGroups` capability. The groups are ordered too. A thread is in at most one group, so a membership is one row keyed by the thread, and deleting a thread or a group takes the row with it. Deleting a group keeps its threads.

Four methods change them, and each answers with every group as it now stands:

| Method | What it does |
| --- | --- |
| `threadGroup/create` | Makes a group, last, with `threads` in it. The client makes the id, so a retry is safe |
| `threadGroup/update` | Renames a group, or moves it to `index` among the groups |
| `threadGroup/delete` | Deletes a group |
| `thread/setGroup` | Puts threads in a group, at `index` or its end, or with no group takes them out |

`thread/list` and the shell snapshot of `orchestration/subscribeShell` carry the groups. Each change appends one host-level event, `threadGroups.changed`, with every group. The list is small and one event with all of it means a client never has to merge.

Guests can't call the methods, and a read-only device can't change groups.

### Agents manage them

Every thread's MCP server has `thread_group_list`, `thread_group_create`, `thread_group_update`, `thread_group_delete`, and `thread_group_set`. They call the same code as the methods, so the app sees an agent's change as it happens.

### The sidebar

The groups list under the pins and above the threads, in Inbox and Traditional. Each has a heading with the group's icon (a stack of cards), its name, and its count. The heading folds the group, and a folded group shows a dot when a thread in it finished, failed, or needs the user. Which groups are folded stays in the app, per computer.

- A group shows its threads in its own order. A pinned thread lists under the pins, and an archived or snoozed one in its drawer, and each returns to its group when that ends.
- A grouped thread stays in its group while it works, not in Working, and auto-archive leaves it alone.
- A thread row's menu adds it to a group, moves it to another, makes a new group from it, or takes it out.
- Dropping a thread row on a group adds it, and on the top or bottom half of one of its rows places it there. Dropping it on the thread list takes it out. While a row is dragged, a New group strip takes it. A thread that joins a group comes out of the pins, Archived, or Snoozed, since otherwise it wouldn't show there.
- Dragging a heading moves the group among its computer's groups.
- A double-click on a heading, F2, or its menu renames it in place. A new group opens with its name selected.
- Its menu deletes it, with Undo, which makes it again with the same id, threads, and place.
- With several computers, a group names its computer and takes only that computer's threads.

## Consequences

- Groups follow the computer, not the app: the phone and the browser client can list them once they draw them.
- A group can't span computers. Same-named groups on two computers stay two groups, unlike Projects ([0097](0097-same-named-projects-span-computers.md)).
- A thread in a group no longer auto-archives, so a group grows until the user archives its threads.
- The sidebar means two things by "group": Today's grouping by repo or day, and these. The code calls these thread groups.
