---
title: Search and history
description: Find threads, messages, files, and commands, and go back to where you were.
sources: [apps/desktop/src/renderer/CommandMenu.tsx, apps/desktop/src/renderer/Find.tsx, apps/desktop/src/renderer/Sidebar.tsx, apps/desktop/src/renderer/keybindings.ts]
---

One menu finds nearly everything in Parallax. Two more searches look inside the open thread and in the sidebar.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## The command menu

Press <kbd>Mod</kbd>+<kbd>K</kbd> and type. It finds:

- commands, such as opening settings or changing the theme;
- repositories, to start a thread in one;
- orchestrators;
- threads by their title, archived ones too;
- threads by what was said in them, with the line that matched.

Use the arrow keys and <kbd>Enter</kbd>. A row with an arrow at its end opens another list. <kbd>Backspace</kbd> in an empty search goes back, and <kbd>Escape</kbd> closes the menu.

Your letters don't have to be next to each other, so `accweb` finds `acme-web`. Results come from every computer that's connected.

## Find in a thread

Press <kbd>Mod</kbd>+<kbd>F</kbd> to search the open thread's conversation.

| Key | What it does |
| --- | --- |
| <kbd>Enter</kbd>, <kbd>Mod</kbd>+<kbd>G</kbd> | Next match |
| <kbd>Shift</kbd>+<kbd>Enter</kbd>, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Previous match |
| <kbd>Escape</kbd> | Closes the search |

## Find a file or text in files

| Shortcut | What it searches |
| --- | --- |
| <kbd>Mod</kbd>+<kbd>P</kbd> | File names in the open thread's folder |
| <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | Text inside the files in that folder |

Choosing a result opens the file in the side panel. A thread must be open, because the search looks in its folder.

## Search the sidebar

Press <kbd>/</kbd> while you aren't typing in a text field, or choose the sidebar's search box. The sidebar then lists only the threads that match, archived ones included.

## Go back and forward

<kbd>Mod</kbd>+<kbd>[</kbd> goes to the thread you had open before, and <kbd>Mod</kbd>+<kbd>]</kbd> goes forward again. The arrows at the top of the sidebar do the same. Threads you deleted are skipped.
