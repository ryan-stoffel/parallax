---
title: Organize threads
description: Pin, group, snooze, archive, and filter threads in the sidebar.
sources: [apps/desktop/src/renderer/Sidebar.tsx, apps/desktop/src/renderer/SidebarParts.tsx, apps/desktop/src/renderer/sidebarPrefs.ts, apps/desktop/src/renderer/attention.ts, apps/desktop/src/renderer/sidebarItems.ts, daemon/src/thread_groups.rs, daemon/src/agents/cleanup.rs]
---

The sidebar lists your threads from every connected computer. It shows which ones need you, and it has a few ways to keep the list short.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Read the list

| Status | Meaning |
| --- | --- |
| **Needs you** | The agent asks for permission or has a question |
| **Working** | The agent works. The row shows for how long. |
| **Waiting** | The turn ended, and something the agent started still runs, such as a command or a subagent |
| **Monitoring** | The turn ended, and `plxd` watches a pull request for the agent |
| **Done** | A turn ended since you last looked |
| **Failed** | A turn ended with an error since you last looked |
| Resumes, with a time | A [usage limit](/docs/threads/usage-limits) stopped it, and it continues then |
| Wakes, with a time | It's snoozed until then |
| **Draft** | You started a message and haven't sent it |

Opening a thread marks it as seen. To mark it as new again, choose **Mark as unread** in its menu or press <kbd>U</kbd>.

A thread rises to the top when you write to it, when its agent stops, and when its snooze ends.

### Sections

The list has these sections, each shown when something is in it:

| Section | What's in it |
| --- | --- |
| **Drafts** | Messages for new threads that you haven't sent |
| **Pinned** | Threads you pinned |
| **Groups** | Your groups |
| The list | Everything else, newest activity first |
| **Working** | Threads whose agents work. It starts folded each time you open the app. |
| **Snoozed** | Threads that wait for their time |
| **Archived** | Threads you finished with, 25 at a time |

### Layouts

**Settings > Appearance > Sidebar > Layout** has two choices:

- **Inbox**, the default, is one list with the newest activity first.
- **Traditional** puts threads in a folder for each repository.

## Filter the list

The filter button shows one repository's threads, or those without a repository. The same menu has view options:

| Option | Choices | Default |
| --- | --- | --- |
| **Group** | **None**, **Repo**, or **Day**. Only in the **Inbox** layout. | **None** |
| **Rows** | **Full**, or **One line** | **Full** |
| **Archive finished threads after** | **Off**, 12 hours, 1 day, 3 days, or 1 week | **Off** |

## Pin a thread

Choose **Pin to top** in its menu, or press <kbd>P</kbd>. Drag pinned threads to order them. A pinned thread isn't archived by the timer.

## Group threads

A group keeps threads together under a name you give, such as "Release 2".

- Choose **Add to group…** in a thread's menu, then a group or **New group**.
- Or drag a thread onto a group.
- Double-click a group's name to rename it.
- Fold a group to hide its threads. A dot shows when one of them has news.
- Deleting a group keeps its threads. **Undo** brings the group back.

A thread is in one group at most, and a group holds threads of one computer. Grouped threads stay in their group while they work, and the timer doesn't archive them. Agents can make and change groups too, if you ask them.

## Snooze a thread

Snoozing hides a thread until a time you choose. Use it for something you can't act on yet.

1. Choose the clock on the thread's row, or press <kbd>S</kbd> for one hour.
2. Pick a time: an hour or a few, **Tomorrow**, **Next week**, or **Pick a date and time**.

The thread comes back to the top at that time. You get a notification only if the app is open then, and it may not come for a snooze of more than about 24 days. The thread comes back early if its agent needs you. **Unsnooze** brings it back now.

## Archive finished threads

Archiving moves a thread out of the way and keeps it. Choose **Archive** in its menu, or press <kbd>E</kbd>.

- You can still open and search an archived thread. Choose **Unarchive** to put it back.
- An archived thread sends no notifications.
- Its worktree stays, unless its pull requests are merged or you turned on a clean-up rule. See [Worktrees](/docs/settings/worktrees).

Two things archive threads for you:

| What | When | Default |
| --- | --- | --- |
| **Archive finished threads after** | A thread you have seen has done nothing for the time you set. Pinned and grouped threads stay. | Off |
| A merged pull request | All of the thread's pull requests are merged or closed, and you haven't written to it since the merge. The worktree and local branch are then deleted too, if nothing would be lost. | On. **Delete merged worktrees** in [Worktrees](/docs/settings/worktrees) turns off deleting, not archiving. |

## Delete a thread

Choose **Delete…** in its menu, or press <kbd>Backspace</kbd>. Parallax asks first. Deleting removes the conversation, its checkpoints, and by default its worktree and branch, with changes that aren't committed or pushed. The files of a thread without a repository go too, unless you turned off **Delete worktrees with deleted threads** in [Worktrees](/docs/settings/worktrees#cleanup). For about five seconds, a message with **Undo** can take it back. After that it can't be undone. See [Delete](/docs/threads#delete).

## Act on several threads

Hold <kbd>Mod</kbd> and click rows, or <kbd>Shift</kbd> and click for a range. Then use the bar that appears to archive them, pin them, or snooze them for an hour. <kbd>Escape</kbd> clears the choice.

After each change, a message shows for about five seconds. While it does, **Undo** or <kbd>Mod</kbd>+<kbd>Z</kbd> takes the change back.

## Rename a thread

Double-click its title, or press <kbd>R</kbd>. A model names a new thread from your first message, and your own name stays.

## Projects

A Project puts threads and orchestrators for one piece of work in one place, with instructions their agents share. Projects are in beta and off by default. Turn them on in **Settings > Beta > Projects**. See [Projects](/docs/orchestrators/projects).
