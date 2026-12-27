---
title: Your first thread
description: Add a repository, give an agent a task, review what it changed, and open a pull request.
sources: [apps/desktop/src/renderer/AddDialog.tsx, apps/desktop/src/renderer/NewThreadPicker.tsx, apps/desktop/src/renderer/NewThread.tsx, apps/desktop/src/renderer/catalog.ts, apps/desktop/src/renderer/RunTargetMenu.tsx, apps/desktop/src/renderer/keybindings.ts]
---

This page takes you from an empty app to a reviewed change. You need one provider that is [signed in](/docs/start/sign-in) and a git repository. Without a repository, you can still start a thread in an empty folder.

Shortcuts here use <kbd>Mod</kbd>, which is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## 1. Add a repository

1. In the sidebar, choose **Add repository**. If you turned Projects on, the button is **New project or repository**, or **New project** in the Traditional sidebar.
2. Pick where the code is:

| Choice | What it does |
| --- | --- |
| **Local folder** | Adds a git repository that's already on one of your computers. Type its path or choose the folder. |
| **Clone from GitHub** | Clones a repository. Type `owner/name` or paste a link, then pick where it goes. |
| **New repository** | Makes an empty repository with a first commit in `~/.parallax/projects/<name>`. |

The palette also lists **New Project** when Projects are on. A Project isn't a repository.

## 2. Start a new thread

1. Press <kbd>Mod</kbd>+<kbd>N</kbd>. The new thread picker opens.
2. Pick your repository.

To work without a repository, press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd>, or pick **No repo**. The agent gets an empty folder of its own.

## 3. Check where it runs

Under the message box are the thread's place and starting point:

- The computer. It starts on this one.
- The workspace. **New worktree** makes a new folder and branch, so your own files stay as they are. **Local checkout** works in your repository's folder.
- The branch it starts from. For a new worktree this is your default branch, unless you pick another.

Keep **New worktree** if you aren't sure. A new worktree starts from committed work, so uncommitted changes in your checkout aren't in it. See [New threads](/docs/threads/new-threads).

## 4. Pick a model and an access level

- The model menu lists the models of every provider that's turned on.
- The access menu sets what the agent may do without asking. New threads start on **Auto-accept edits**: the agent edits files on its own and asks before other actions, such as commands. See [Access levels](/docs/threads/access).

## 5. Send your message

Type what you want and press <kbd>Enter</kbd>. Say what the result should be and how to check it, for example:

```text
The sign-in page redirects to / after login. It should go back to the page the
user came from. Add a test, and run the test suite when you're done.
```

The thread opens and the agent starts. Parallax gives the thread a title and a branch name from your first message after it starts.

## 6. Answer when it asks

When the agent needs you, the thread shows a request, and its row in the sidebar says **Needs you**. Approve it, deny it, or write a note. See [Approvals and questions](/docs/threads/approvals).

You can type while the agent works:

- <kbd>Enter</kbd> queues your message for the next turn.
- <kbd>Mod</kbd>+<kbd>Enter</kbd> steers, which gives the message to the agent now.
- <kbd>Escape</kbd> or the Stop button stops the turn.

## 7. Review the changes

1. Press <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> to open the side panel.
2. Open **Changes** to read the diff.
3. If something is wrong, say so in the thread. To undo turns, see [Checkpoints and revert](/docs/threads/checkpoints).

## 8. Ship it

The thread's git menu commits, pushes, and opens a pull request. This needs the GitHub CLI signed in on that computer. See [Git and pull requests](/docs/git).

When you're done with a thread, archive it. Its conversation stays, and a new message brings it back. See [Organize the sidebar](/docs/threads/sidebar).
