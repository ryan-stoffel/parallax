---
title: Keyboard shortcuts
description: Every keyboard shortcut in Parallax, on macOS, Windows, and Linux.
sources: [apps/desktop/src/renderer/keybindings.ts, apps/desktop/src/renderer/Composer.tsx, apps/desktop/src/renderer/Sidebar.tsx, apps/desktop/src/renderer/settings/KeybindSettings.tsx]
---

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux. <kbd>Alt</kbd> is <kbd>Option</kbd> on a Mac.

## Shortcuts you can change

Change these in **Settings > Keybindings**. See [Keybindings](/docs/settings/keybindings).

### Navigation

| Command | macOS | Windows and Linux |
| --- | --- | --- |
| **Command Menu: Toggle** | <kbd>Cmd</kbd>+<kbd>K</kbd> | <kbd>Ctrl</kbd>+<kbd>K</kbd> |
| **File Picker: Toggle** | <kbd>Cmd</kbd>+<kbd>P</kbd> | <kbd>Ctrl</kbd>+<kbd>P</kbd> |
| **Project Search: Toggle** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> |
| **Settings: Open** | <kbd>Cmd</kbd>+<kbd>,</kbd> | <kbd>Ctrl</kbd>+<kbd>,</kbd> |
| **Settings: Open Keybindings** | None | None |
| **Settings: Open Providers** | None | None |
| **Settings: Open Projects** | None | None |
| **Usage: Open** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>U</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd> |
| **Issues: Switch List and Board** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> |
| **History: Back** | <kbd>Cmd</kbd>+<kbd>[</kbd> | <kbd>Ctrl</kbd>+<kbd>[</kbd> |
| **History: Forward** | <kbd>Cmd</kbd>+<kbd>]</kbd> | <kbd>Ctrl</kbd>+<kbd>]</kbd> |

### Threads

| Command | macOS | Windows and Linux |
| --- | --- | --- |
| **Thread: New** | <kbd>Cmd</kbd>+<kbd>N</kbd> | <kbd>Ctrl</kbd>+<kbd>N</kbd> |
| **Thread: New Without Repo** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> |
| **Thread: New Orchestrator** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> |
| **Thread: Find** | <kbd>Cmd</kbd>+<kbd>F</kbd> | <kbd>Ctrl</kbd>+<kbd>F</kbd> |
| **Thread: Go to Parent** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>Up</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Up</kbd> |
| **Thread: Next Sibling** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>Right</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Right</kbd> |
| **Thread: Previous Sibling** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>Left</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Left</kbd> |
| **Tab: New** | <kbd>Cmd</kbd>+<kbd>T</kbd> | <kbd>Ctrl</kbd>+<kbd>T</kbd> |
| **Tab: Close** | <kbd>Cmd</kbd>+<kbd>W</kbd> | <kbd>Ctrl</kbd>+<kbd>W</kbd> |
| **Tab: Next** | <kbd>Ctrl</kbd>+<kbd>Tab</kbd> | <kbd>Ctrl</kbd>+<kbd>Tab</kbd> |
| **Tab: Previous** | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> |
| **Split: Focus Thread 1** to 4 | <kbd>Ctrl</kbd>+<kbd>1</kbd> to <kbd>4</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd> to <kbd>4</kbd> |

The Tab commands work only while **Settings > Beta > Tabs** is on. It's off by default.

### Panels, code, and appearance

| Command | macOS | Windows and Linux |
| --- | --- | --- |
| **Sidebar: Toggle** | <kbd>Cmd</kbd>+<kbd>S</kbd> | <kbd>Ctrl</kbd>+<kbd>S</kbd> |
| **Side Panel: Toggle** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>B</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> |
| **Browser: Toggle** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> |
| **Terminal: Toggle** | <kbd>Cmd</kbd>+<kbd>J</kbd> | <kbd>Ctrl</kbd>+<kbd>J</kbd> |
| **Folder: Open in Default App** | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>O</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>O</kbd> |
| **Pull Request: Open on GitHub** | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> |
| **Appearance: Cycle** | None | None |
| **Appearance: Toggle Word Wrap** | None | None |
| **Appearance: Larger Text** | None | None |
| **Appearance: Smaller Text** | None | None |

**Browser: Toggle** opens the browser, or goes to it. It doesn't close it.

While a terminal has the focus on Windows and Linux, <kbd>Ctrl</kbd> with only a letter goes to the shell. These still run in Parallax:

- **Terminal: Toggle**
- <kbd>Ctrl</kbd>+<kbd>1</kbd> to <kbd>Ctrl</kbd>+<kbd>9</kbd>
- Shortcuts that also have <kbd>Shift</kbd> or <kbd>Alt</kbd>
- Shortcuts you set to work [in a terminal](/docs/settings/keybindings)

On macOS, every shortcut works there.

## In the message box

| Key | What it does |
| --- | --- |
| <kbd>Enter</kbd> | Sends, or queues while the agent works |
| <kbd>Shift</kbd>+<kbd>Enter</kbd> | Starts a new line |
| <kbd>Mod</kbd>+<kbd>Enter</kbd> | Steers the running turn. On New thread, starts the thread in the background and keeps you there. |
| <kbd>Escape</kbd> | Stops the agent |
| Hold <kbd>Fn</kbd>, macOS only | [Dictates](/docs/threads/voice) |

If **Settings > General > Send shortcut** is <kbd>Mod</kbd>+<kbd>Enter</kbd>, that sends, <kbd>Enter</kbd> starts a new line, and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> steers.

## In the sidebar

These act on the row that has the focus.

| Key | What it does |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd> | Moves between rows |
| <kbd>E</kbd> | Archives, or takes out of the archive |
| <kbd>S</kbd> | Snoozes for an hour |
| <kbd>P</kbd> | Pins or unpins |
| <kbd>U</kbd> | Marks as unread |
| <kbd>R</kbd> | Renames |
| <kbd>A</kbd> | Opens the row's menu |
| <kbd>X</kbd> | Picks the row, to act on several |
| <kbd>Shift</kbd>+<kbd>X</kbd> | Picks the rows up to this one |
| <kbd>Backspace</kbd>, <kbd>Delete</kbd> | Deletes, after asking |

These work wherever the focus is, unless you're typing in a text field:

| Key | What it does |
| --- | --- |
| <kbd>Alt</kbd>+<kbd>Up</kbd>, <kbd>Alt</kbd>+<kbd>Down</kbd> | Goes to the previous or next thread that needs you |
| <kbd>/</kbd> | Goes to the sidebar's search |
| <kbd>Mod</kbd>+<kbd>Z</kbd> | Takes back the last change in the sidebar, while its message shows |
| <kbd>Escape</kbd> | Clears the picked rows |

<kbd>Mod</kbd>+<kbd>1</kbd> to <kbd>Mod</kbd>+<kbd>9</kbd> open the first nine rows, also while you type.

## Elsewhere

- [In a thread's search](/docs/threads/search#find-in-a-thread)
- [In the browser](/docs/threads/browser#shortcuts)
- [In questions from an agent](/docs/threads/approvals#questions)
