---
title: Keybindings
description: See, change, add, and reset keyboard shortcuts.
sources: [apps/desktop/src/renderer/settings/KeybindSettings.tsx, apps/desktop/src/renderer/keybindings.ts]
---

Open **Settings > Keybindings**. It lists every command with its keys. The default keys are in [Keyboard shortcuts](/docs/threads/shortcuts).

## Change a shortcut

1. Find the command. You can search by its name or by keys.
2. Choose its keys, or **Unassigned**.
3. Press the new keys.

Press <kbd>Escape</kbd> to cancel, or <kbd>Backspace</kbd> or <kbd>Delete</kbd> to leave the command without keys.

Rules for keys:

- Hold <kbd>Cmd</kbd> or <kbd>Ctrl</kbd> with a key on macOS, and <kbd>Ctrl</kbd> on Windows and Linux.
- Keys for editing text, such as copy, paste, and undo, can't be used.
- <kbd>Cmd</kbd> with 1 to 9 on macOS, and <kbd>Ctrl</kbd> with 1 to 9 on Windows and Linux, open the first nine threads in the sidebar and can't be used.
- A command has one shortcut.

If another command has the keys, choose **Replace it** to take them from it, or **Keep it** to leave things as they were.

## When a shortcut works

The menu under **When** limits a shortcut to where you're typing:

| Choice | The shortcut works |
| --- | --- |
| Always | Everywhere |
| `!terminalFocus` | Outside the terminal |
| `terminalFocus` | Only in the terminal |
| `!inputFocus` | Outside text fields |
| `inputFocus` | Only in text fields |

## Add a shortcut

**Add keybinding** starts from the command: pick when it applies and the command, press the keys, and choose **Save**.

## Reset

Each changed shortcut has a reset button. **Reset all** brings every default back.

## Edit as JSON

**Edit keybindings as JSON** shows every shortcut as text. Use it to copy your shortcuts to another computer. Each entry has a command's id, its `key`, and its `when`. A `key` such as `Mod+KeyK` names the physical key. `Mod` is Cmd on macOS and Ctrl elsewhere, and `null` removes the shortcut. Choose **Apply** to use it.

## Fixed shortcuts

The **Built in** section lists keys you can't change here, such as sending a message. A repository's [saved action](/docs/threads#saved-actions) keeps its own keys, which you set on the action. Whether Enter sends a message is in [General](/docs/settings/general#preferences).
