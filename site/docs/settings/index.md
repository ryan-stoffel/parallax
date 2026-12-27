---
title: Settings
description: How to open and search the settings, what each page holds, and where Parallax keeps them.
sources: [apps/desktop/src/renderer/settings/search.ts, apps/desktop/src/renderer/Settings.tsx, apps/desktop/src/renderer/stored.ts]
---

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

Press <kbd>Mod</kbd>+<kbd>,</kbd> to open the settings. Changes apply at once. There's no save button, except in a few forms such as a project's scripts.

## Find a setting

Type in the search box at the top left. It looks through the names of settings on every page. A few aren't in it, such as **Language** and **Clean up dictation**, which are both in [General](/docs/settings/general). Press <kbd>/</kbd> to get to the box.

Choose a result to go to that setting. Press <kbd>Escape</kbd> to clear the search, and again to leave the settings.

## Settings pages

| Group | Page | What it holds |
| --- | --- | --- |
| **App** | [General](/docs/settings/general) | Language, opening folders, notifications, updates |
| **App** | [Appearance](/docs/settings/appearance) | Themes, colors, fonts, chat, sidebar |
| **App** | [Accessibility](/docs/settings/accessibility) | Contrast, text size, motion, diff colors |
| **App** | [Keybindings](/docs/settings/keybindings) | Keyboard shortcuts |
| **Agents** | [Providers](/docs/providers) | The agents and their accounts |
| **Agents** | [Threads](/docs/settings/threads) | What a new thread starts with, resuming, importing |
| **Agents** | [Orchestrators](/docs/settings/orchestrators) | Defaults, and each orchestrator's settings |
| **Agents** | [Schedules, Secrets](/docs/settings/schedules-and-secrets) | Scheduled prompts, and secrets for agents |
| **Agents** | [Browser](/docs/settings/browser) | The side panel's browser |
| **Agents** | [Devices, Computer use](/docs/settings/devices-and-computer-use) | Simulators, and control of Mac apps |
| **Code** | [Projects](/docs/settings/projects) | Each repository's defaults and scripts |
| **Code** | [Source control, Issue trackers](/docs/settings/source-control) | GitHub, pull requests, Linear, Jira |
| **Code** | [Worktrees](/docs/settings/worktrees) | Branches, and cleaning up |
| **Connections** | [Parallax Connect, Computers, Sharing & access](/docs/settings/computers) | Your other computers and devices |
| **System** | [Storage](/docs/settings/storage) | What Parallax keeps on disk |
| **System** | [Beta](/docs/settings/beta) | Unfinished features |
| **System** | [About](/docs/settings/about) | Version, updates, licenses |

How to turn off usage events is in [Privacy](/docs/settings/privacy). There's no settings page for it.

## Where settings are kept

Some settings belong to the app, and others to a computer that runs agents.

| Kept by | Settings |
| --- | --- |
| This app | General, Appearance, Accessibility, Keybindings, Browser, Beta, defaults for new threads and orchestrators, a repository's thread defaults |
| Each computer | Providers, secrets, schedules, repositories' scripts and icons, branch prefix, worktree cleanup, resuming, sharing |

Settings kept by the app don't follow you to another computer or to the browser. If a setting is kept on each computer and you have several, its page shows a menu to pick one, or it changes all connected ones. **Differs across computers** means they don't agree. Your next change sets them all.
