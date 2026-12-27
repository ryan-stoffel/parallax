---
title: Tabs and split view
description: See up to four threads at once, and turn on tabs for threads.
sources: [apps/desktop/src/renderer/SplitTiles.tsx, apps/desktop/src/renderer/splitLayout.ts, apps/desktop/src/renderer/tabState.ts, apps/desktop/src/renderer/keybindings.ts]
---

You can have up to four threads next to each other in one window. If you prefer to switch between threads in one place, turn on tabs.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Split the window

- Right-click a thread in the sidebar and choose **Open side by side**.
- Or drag a thread from the sidebar to the edge or corner of the open thread where you want it.

Threads fill a grid of two by two. Each one has a header with its title and a button that closes it. Closing it only takes it off the screen. Its agent goes on working.

| To | Do this |
| --- | --- |
| Change the sizes | Drag the line between two threads. No thread gets smaller than a fifth of the space. |
| Make them even | Double-click the line |
| Do it with the keyboard | Move the focus to the line, then use the arrow keys |
| Focus a thread on macOS | <kbd>Ctrl</kbd>+<kbd>1</kbd> to <kbd>Ctrl</kbd>+<kbd>4</kbd> |
| Focus a thread on Windows and Linux | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd> to <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>4</kbd> |

The side panel and the terminal drawer belong to the thread that has the focus. In a small window, threads that don't fit are stacked.

## Tabs

Tabs are off by default. Turn them on in **Settings > Beta > Tabs**. Each part of a split then has a row of tabs.

| To | Do this |
| --- | --- |
| Open a new tab | <kbd>Mod</kbd>+<kbd>T</kbd>, or the plus after the tabs |
| Open a thread in a new tab | Middle-click it in the sidebar, or choose **Open in new tab** in its menu |
| Close a tab | <kbd>Mod</kbd>+<kbd>W</kbd>, a middle click, or the X |
| Go to the next or previous tab | <kbd>Ctrl</kbd>+<kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> |
| Move a tab to another part of the split | Drag it there |

A thread is open in one tab at a time. Opening it again goes to that tab.
