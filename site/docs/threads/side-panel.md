---
title: Side panel
description: Open a thread's diff, files, terminal, browser, devices, and pull requests beside the conversation.
sources: [apps/desktop/src/renderer/SidePanel.tsx, apps/desktop/src/renderer/ThreadDetails.tsx, apps/desktop/src/renderer/ThreadTerminal.tsx, apps/desktop/src/renderer/ChangesDiff.tsx]
---

The side panel shows what belongs to a thread next to its conversation: the diff, the files, a terminal, a browser. Each view is a tab, and each thread keeps its own set of tabs.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Open a view

1. Press <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd>, or choose the panel button in the top bar.
2. Pick a view, or press its letter. To add another later, choose **Open a view** at the end of the tabs.

| View | Letter | What it shows |
| --- | --- | --- |
| **Browser** | <kbd>B</kbd> | Web pages in tabs. See [Browser](/docs/threads/browser). |
| **Device** | <kbd>M</kbd> | iOS simulators and Android emulators. See [Simulators and emulators](/docs/agent-tools/devices). |
| **Terminal** | <kbd>T</kbd> | A shell in the thread's folder. See [Terminal](/docs/terminal). |
| **Files** | <kbd>F</kbd> | The thread's folder, with an editor. See [Files and editor](/docs/threads/files). |
| **Diff** | <kbd>D</kbd> | What the thread changed. See [Checkpoints](/docs/threads/checkpoints#review-changes). |
| **Pull requests** | <kbd>P</kbd> | Pull requests linked to the thread. See [Pull requests](/docs/git/pull-requests). |

The letters work while the panel has the focus and lists the views.

Some tabs open on their own terms:

- A pull request opens in a tab with its number.
- A file the agent presented opens in a tab with its name.
- A page the agent browses opens in a tab you can watch.

In an [orchestrator](/docs/orchestrators), the panel also has **Orchestrator**, **Knowledge**, and **Agents**.

## Arrange the panel

| To | Do this |
| --- | --- |
| Change its width | Drag its edge |
| Fill the window with it | Choose **Full screen** |
| Go back | Choose **Exit full screen** |
| Close a tab | Point at the tab and choose the X on its icon |
| Hide the panel | Choose **Hide side panel**, or use the shortcut again |

Closing the last tab closes the panel.

## Read a diff

The **Diff** view shows every changed file in one list.

- Switch between one column and side by side. Side by side needs a wide panel.
- Show the file tree to jump to a file.
- Fold a file at its header.
- Point at a line and choose the plus, or drag over several lines, to write a comment on them. The comment goes into the message box, so the agent knows which lines you mean.

## Thread details

The button beside the thread's title opens **Thread details**: the thread's folder and branch, its actions and scripts, its pull requests, its subagents, its context window, and what it used. Choose **Customize Thread details** to pick the sections it shows.

## The terminal drawer

<kbd>Mod</kbd>+<kbd>J</kbd> opens a terminal under the conversation instead of beside it. It can hold several shells. See [Terminal](/docs/terminal).
