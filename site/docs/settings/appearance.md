---
title: Appearance
description: Themes, colors, the window's background, fonts, how chat looks, and the sidebar's layout.
sources: [apps/desktop/src/renderer/settings/AppearanceSettings.tsx, apps/desktop/src/renderer/settings/ColorSettings.tsx, apps/desktop/src/renderer/settings/TypographySettings.tsx, apps/desktop/src/renderer/settings/AddThemeDialog.tsx, apps/desktop/src/renderer/appearance.ts, apps/desktop/src/renderer/sidebarPrefs.ts, apps/desktop/src/renderer/prefs.ts, apps/desktop/src/renderer/vscodeThemes.ts]
---

Open **Settings > Appearance**. These settings stay on this computer.

## Theme

| Setting | Default | What it does |
| --- | --- | --- |
| **Color scheme** | **System** | Light, dark, or whichever your system uses |
| **Light theme** | Parallax's own | The theme in light mode |
| **Dark theme** | Parallax's own | The theme in dark mode |
| **Nightly style** | On | A night sky over the sidebar and on the send button. Only nightly versions have it. |

### Add a theme

You can use color themes made for VS Code. They come from Open VSX, a public registry of extensions.

1. Choose **Add theme**.
2. Pick a popular one, or search.
3. Choose **Add**. Its light and dark variants join the two theme menus.

Remove one under **Installed themes** with its remove button. Parallax only uses a theme's colors and doesn't run any code from it.

## Colors

Under **Customize** you can change single colors of a theme. Pick **Light** or **Dark** to choose which of your two themes to change. Each theme keeps its own changes.

You can change the accent, backgrounds, text, added and removed lines, warnings, and the colors of code. **Reset all** brings the theme's own colors back.

**Edit as JSON** shows the changes as text, so you can copy them to another computer. It takes any color CSS knows.

## Window

These show in the desktop app only.

| Setting | Default | What it does |
| --- | --- | --- |
| **Background** | **Opaque** | **Clear** lets the desktop show through the window. **Blurred** frosts it, on systems that can. |
| **Background opacity** | 75% | How much of the theme covers what shows through. Can't be changed while the background is opaque. |

If **Restart to finish** appears, your system makes a window see-through only when it opens. Choose **Restart Parallax**. On Linux, **Blurred** also depends on your compositor.

## Text

| Setting | Default | What it does |
| --- | --- | --- |
| **Interface font** | Inter, 13 px | The font and size of everything outside code. Sizes go from 11 to 20 px, and the whole interface grows with it. |
| **Code font** | 12 px | The font and size of code, diffs, files, and the terminal. Sizes go from 10 to 24 px. |
| **Word wrap** | On | Whether long lines wrap in code blocks, diffs, and files. You can switch it for one of them where you read it. |

You can pick a font that comes with Parallax, one that's installed, or type the name of another.

## Chat

| Setting | Default | What it does |
| --- | --- | --- |
| **Rich text composer** | On | Formats Markdown in the message box as you type |
| **Render math** | On | Shows LaTeX such as `$x^2$` as math |
| **Tool calls** | **Show all** | Which of an agent's commands, edits, and searches a thread shows |

**Tool calls** has four choices:

| Choice | What shows |
| --- | --- |
| **Show all** | Every step |
| **Hide successful** | Only the steps that failed |
| **Hide all** | No steps |
| **Zen** | Only each turn's answer |

Approvals, questions, and errors always show.

## Sidebar

| Setting | Default | What it does |
| --- | --- | --- |
| **Layout** | **Inbox** | **Inbox** lists threads by activity, newest first. **Traditional** groups them in a folder for each repository. |
| **Rounded corners** | On | Rounds the corners of the area beside the sidebar. Not on Linux, where they're always square. |
| **Projects** | On | A row at the top of the **Traditional** layout. Off, it's under **More**. |
| **Pull requests**, **Issues**, **Usage** | Off | The same for these pages |
| **Working section** | On | Lists threads that are working in a section of their own |
| **Archive pages** | On | Shows 25 archived threads at a time. Off, it lists all of them. |

See [The sidebar](/docs/threads/sidebar).
