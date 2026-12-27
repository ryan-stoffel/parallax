---
title: Projects
description: Give a repository its own icon, thread defaults, and scripts, and a Project its instructions.
sources: [apps/desktop/src/renderer/settings/ProjectSettings.tsx, apps/desktop/src/renderer/settings/ScriptSettings.tsx, apps/desktop/src/renderer/prefs.ts, crates/parallax-protocol/src/thread.rs]
---

**Settings > Projects** has a page for each repository you've added, on every connected computer. If you use [Projects](/docs/settings/beta#projects), the beta feature that groups chats, they're listed too.

## Repository settings

### General

**Project icon** shows in the sidebar. Without one, Parallax uses the repository's initials. Choose **Choose icon** for a symbol, or **Choose file** for your own image.

### New thread defaults

A new thread in this repository starts with these instead of the ones in [Threads](/docs/settings/threads) and [Worktrees](/docs/settings/worktrees). Each has a button that goes back to the general default.

| Setting | What it sets |
| --- | --- |
| **Model** | The model |
| **Reasoning** | How hard it thinks, and its context window and fast mode |
| **Permissions** | What it may do without asking |
| **Workspace** | A new worktree or the local checkout |
| **Base branch** | The branch a new worktree starts from |

### Scripts

A script is a command for this repository, such as one that installs packages. Choose **Add script**, give it a **Name** and a **Command**, and choose **Save**.

| Option | What it does |
| --- | --- |
| **On a new worktree** | Runs it each time a thread makes a worktree |
| **Agent waits for it** | The agent starts only when the script is done |
| **When a thread settles** | Runs it when an agent marks a thread as settled, with one of Parallax's tools. The app has no button for that. A finished turn, or archiving the thread, doesn't run it. |

Scripts are kept on the computer that has the repository. How they run is in [Setup scripts](/docs/git/setup-scripts).

If the repository has a `parallax.json` with scripts, they show under **From parallax.json**. They don't run until you choose **Import** and save.

### Git

Shows the remote its pull requests go to, the branch that's checked out, and the default branch. You can't change them here.

## Project settings

A Project, from the beta feature, has:

| Setting | What it does |
| --- | --- |
| **Name** | Its name in the sidebar |
| **Project icon** | Its icon |
| **Instructions** | Text that every thread in it is told, up to 32 KB |
