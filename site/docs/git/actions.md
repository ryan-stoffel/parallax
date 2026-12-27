---
title: Repository actions
description: Save the commands you run often as buttons, and run them in a thread's own folder.
sources: [apps/desktop/src/renderer/Actions.tsx, apps/desktop/src/renderer/threadDetailsItems.ts]
---

An action is a saved command for a repository, such as starting the dev server or running the tests. You run it from **Thread details**, and it runs in that thread's folder. Use actions for commands you start yourself. For a command that prepares a new thread's worktree, use a [setup script](/docs/git/setup-scripts).

## Add an action

1. Open a thread in the repository, and open **Thread details**.
2. Choose **Add action**.
3. Fill in the form and choose **Save action**.

| Field | What it's for |
| --- | --- |
| **Name** | The button's label. **Choose icon** beside it changes its picture. |
| **Keybinding** | Optional. Press the shortcut you want while the field is focused. <kbd>Backspace</kbd> clears it. It must include <kbd>Cmd</kbd> or <kbd>Ctrl</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux, and can't be one that Parallax or text editing already uses. |
| **Command** | What runs in the terminal |
| **Preview URL (optional)** | A page that the action serves, such as `localhost:3000`. Only `http` and `https` pages open. |
| **Open preview when this action runs** | Opens that page in the side panel's browser when you start the action |

To change or delete an action, click the pencil beside it.

## Run an action

Click it in **Thread details**, or press its shortcut. It runs in the thread's terminal, so you can watch it and stop it there.

A new thread that hasn't started yet has no folder, so its actions say **No folder to run in yet**.

## Limits

- Actions are stored in this copy of the app, for one repository. They don't move to your other computers, and teammates don't get them.
- The command runs with everything your own shell can do. Parallax doesn't ask before it runs.
