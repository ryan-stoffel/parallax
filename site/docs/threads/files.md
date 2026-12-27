---
title: Files and editor
description: Browse a thread's folder, edit files, and settle conflicts with an agent's edits.
sources: [apps/desktop/src/renderer/FilesPanel.tsx, apps/desktop/src/renderer/FileEditor.tsx, apps/desktop/src/renderer/openFiles.ts, daemon/src/agents/review.rs]
---

The **Files** view shows the folder a thread works in and lets you edit its files. Use it for small changes, to read what an agent wrote, or to work on another computer's files without copying them. It works the same for a thread on another computer.

Open it from the [side panel](/docs/threads/side-panel), or press <kbd>Mod</kbd>+<kbd>P</kbd> and type a file's name.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Browse

- Select a file once to preview it. Its name is slanted, and the next file you select replaces it.
- Double-click a file, or start to edit it, to keep its tab open.
- Folders update by themselves when files change on disk.
- **Collapse folders** closes them all.
- **Search files** finds file names first, then text inside files.

To create, rename, or delete, use the buttons over the tree or a row's menu:

| Action | Notes |
| --- | --- |
| **New file**, **New folder** | Goes into the selected folder |
| **Rename** | Also <kbd>F2</kbd> |
| **Delete** | Asks first. It's permanent, and nothing goes to the trash. |

## Edit

Edits save by themselves a little over half a second after you stop typing. <kbd>Mod</kbd>+<kbd>S</kbd> saves right away while the editor has the focus.

The editor's menu and bar have:

| Item | What it does |
| --- | --- |
| **Word wrap** | Wraps long lines |
| **Go to line** | Jumps to a line |
| Find and replace | <kbd>Mod</kbd>+<kbd>F</kbd> in the editor, with **Match case**, **Whole word**, and **Regular expression** |
| **Preview**, **Split preview** | Shows a Markdown file as a page, or both side by side |
| **Open in** | Opens the file in another app on this computer |

Images and videos show as they are. A binary file or a file that is too large shows a note instead. You can't edit a link to another file or a file that mixes line endings.

## When you and an agent edit the same file

The editor checks the file on disk every three seconds. If it changed and you have no unsaved edits, the new text shows. If both changed, the editor stops saving and says **This file changed on disk**:

| Choice | What it does |
| --- | --- |
| **Compare** | Shows both versions |
| **Use disk version** | Drops your edits |
| **Keep my edits** | Writes yours over the other |

If the file was deleted, **Save again** writes it back.

> [!TIP]
> Your edits in a worktree are part of the thread. They're in the next checkpoint, and the thread's next commit includes them.
