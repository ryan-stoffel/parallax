---
title: Browser
description: Use the browser in the side panel, with its toolbar, page sizes, extensions, and shortcuts.
sources: [apps/desktop/src/renderer/Browser.tsx, apps/desktop/src/renderer/browserSettings.ts, apps/desktop/src/main/extensions.ts, apps/desktop/src/main/downloads.ts]
---

Parallax has a browser in the side panel. You use it to look at the app you're building or to read documentation. Agents don't use this browser. They have one of their own, described in [What agents do in a browser](/docs/agent-tools/browser).

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Your tabs

Press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>, or choose **Browser** in the side panel. Type an address, or words to search for. Only `http` and `https` addresses open.

Each thread has its own tabs, and they come back when you open the app again. Sign-ins are shared by all threads and kept apart from your other browsers.

> [!NOTE]
> Your tabs run on the computer you're sitting at. For a thread on another computer, `localhost` in your tab is this computer, not that one.

### Toolbar

| Item | What it does |
| --- | --- |
| Back, Forward, Reload | As in other browsers |
| Home | Hidden until you turn on **Show home button** in [settings](/docs/settings/browser) |
| Star | Bookmarks the page. Bookmarks show in a bar under the toolbar. |
| Downloads | Lists downloads, and opens or cancels them |
| Extensions | The buttons of the extensions you pinned |
| More | **New tab**, **History**, bookmarks, **Extensions**, browsing data, **Zoom**, find, print, **Desktop site**, **Developer tools**, and settings |

### Page size

**View** in the menu sets how wide the page thinks the window is:

| Choice | Meaning |
| --- | --- |
| Desktop | The page is laid out as on a monitor and scaled to fit |
| Panel | The page is as wide as the panel |
| Custom | A width and height you choose, each from 200 to 4,096 pixels |

### Extensions

You can add Chrome extensions. Open the Chrome Web Store in a tab and choose **Add to Chrome**, or add one by its link in **Settings > Browser**. **Load unpacked…** there loads an extension from a folder. Not every Chrome extension works, since this isn't Chrome.

## An agent's tab

An agent's own browser tab opens in the side panel too, and says that the agent is browsing. You can watch it and take it over. See [Watch and take over](/docs/agent-tools/browser#watch-and-take-over).

## Shortcuts

These work while a page or the browser has the focus. They can't be changed.

| Shortcut | What it does |
| --- | --- |
| <kbd>Mod</kbd>+<kbd>L</kbd> | Goes to the address bar |
| <kbd>Mod</kbd>+<kbd>T</kbd> | Opens a tab |
| <kbd>Mod</kbd>+<kbd>W</kbd> | Closes the tab |
| <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | Opens the last closed tab again |
| <kbd>Mod</kbd>+<kbd>R</kbd> | Reloads |
| <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> | Reloads without the cache |
| <kbd>Mod</kbd>+<kbd>[</kbd>, <kbd>Mod</kbd>+<kbd>]</kbd> | Back, forward |
| <kbd>Mod</kbd>+<kbd>F</kbd> | Finds text on the page |
| <kbd>Mod</kbd>+<kbd>G</kbd>, <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Next match, previous match |
| <kbd>Mod</kbd>+<kbd>=</kbd>, <kbd>Mod</kbd>+<kbd>-</kbd>, <kbd>Mod</kbd>+<kbd>0</kbd> | Zoom in, out, and back to normal |
| <kbd>Mod</kbd>+<kbd>D</kbd> | Bookmarks the page |
| <kbd>Mod</kbd>+<kbd>P</kbd> | Prints |
| <kbd>Mod</kbd>+<kbd>1</kbd> to <kbd>8</kbd> | Goes to that tab |
| <kbd>Mod</kbd>+<kbd>9</kbd> | Goes to the last tab |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | Next tab, previous tab |
| <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>Right</kbd>, <kbd>Left</kbd> on macOS | Next tab, previous tab |
| <kbd>Ctrl</kbd>+<kbd>Page Down</kbd>, <kbd>Page Up</kbd> on Windows and Linux | Next tab, previous tab |
| <kbd>Cmd</kbd>+<kbd>Y</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>H</kbd> on Windows and Linux | Opens the history |

The browser's settings are in [Settings > Browser](/docs/settings/browser).
