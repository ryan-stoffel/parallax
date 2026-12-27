---
title: Projects
description: Group threads that share instructions and files. A beta feature you turn on in Settings.
sources: [daemon/src/projects.rs, apps/desktop/src/renderer/projectList.ts, apps/desktop/src/renderer/ProjectHome.tsx, apps/desktop/src/renderer/ProjectsPage.tsx, apps/desktop/src/renderer/ThreadProjectMenu.tsx, apps/desktop/src/renderer/settings/BetaSettings.tsx, crates/parallax-protocol/src/lib.rs]
---

A Project is a set of threads that share instructions and files. Use one for work that isn't tied to a single repository, such as studying, writing, or research, or to give a group of threads the same background without repeating it.

> [!NOTE]
> Projects are a beta feature. They're off until you turn on **Settings > Beta > Projects**. If one of your computers already has a Project, they're on for you.

## Projects and orchestrators

The two are separate, and you can use either without the other.

| | Project | [Orchestrator](/docs/orchestrators) |
| --- | --- | --- |
| What it is | A group of threads | A chat that starts and reviews other threads |
| Who starts the threads | You | The orchestrator |
| What the threads share | Instructions and files you give them | A brief, memory, a board, and an integration branch |
| Repository | None needed | One, which it works on |

An orchestrator can be in a Project and follows its instructions. Its subagents aren't in the Project, so what they need to know has to come from the orchestrator's specs, brief, or memory.

In older versions, Projects were called Spaces, and orchestrators were called Projects.

## Create a Project

1. Turn on **Settings > Beta > Projects**.
2. Open **Projects** from the sidebar and click **New project**.
3. Pick an icon, type a name, and click **Create**.

The Project opens with a composer at the top. A thread you start there belongs to the Project and stays in it. It works in a private repository Parallax makes for the Project, so its agent has a place to write files without touching any of your repositories.

## Instructions

**Instructions** are added to what every agent in the Project is told when it starts. For example:

```text
I'm preparing for a statistics exam. Answer as a patient tutor.
Show the steps first, then the result. Use the course notes in this Project.
```

Click **Add** or **Edit** beside **Instructions**, or go to **Settings > Projects** and choose the Project. Instructions can be up to 32 KiB.

A change reaches a thread the next time its agent starts, not in the middle of a turn.

## Files

Drop files on **Files**, or click to add them. Every thread in the Project is told where they are and can read them when it needs to. A Project can have up to 50 files.

The files are copied to the computer the Project is on. Changing the original later doesn't change the copy. To replace a file, remove it and add it again.

## Add a thread you already have

- On the Project's page, use **Add threads** beside **Threads**, then pick one or more.
- From a thread's menu, choose **Add to Project…**. A thread that's already in one shows **Move to Project…**.

The thread keeps working in its own repository. It also gets the Project's instructions and files. A thread can be in one Project at a time.

To take it out, open the same menu and choose **Remove from Project**. A thread that was started in a Project stays there, and its menu says "Started in this Project, so it stays here".

An archived thread is restored when you add it.

## Find your Projects

The **Projects** page lists all of them, with search, a filter (**All**, **Pinned**, **With files**, **With instructions**), and sorting by **Recent activity**, **Name**, **Created**, or **Most threads**. Pin a Project to keep it in the sidebar.

## Projects on several computers

A Project belongs to the computer you made it on. If you add a thread from another computer, Parallax makes a Project with the same name there and gives it the same instructions. The files aren't copied, so add them on that computer too. A Project's page shows the threads of every Project with its name.

## Delete a Project

Choose **Delete…** in its menu.

> [!WARNING]
> This deletes the Project's instructions, the files you added, the threads started in it, and the Project's own folder with everything agents wrote there. Copy out anything you want to keep first. This can't be undone.

Threads you added from elsewhere aren't deleted. They go back to being ordinary threads.
