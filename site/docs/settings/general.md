---
title: General
description: Language, opening folders, notifications, dictation, the send shortcut, and updates.
sources: [apps/desktop/src/renderer/settings/GeneralSettings.tsx, apps/desktop/src/i18n/languages.ts, apps/desktop/src/renderer/language.ts, apps/desktop/src/renderer/prefs.ts, apps/desktop/src/main/updater.ts]
---

Open **Settings > General**.

## Language

**Language** sets the language of Parallax's menus and text. The default is **System**, which follows your operating system if Parallax has that language, and otherwise uses English. The window reloads when you change it.

Parallax has 26 languages:

- English, Czech, Danish, German, Greek, Spanish, Finnish, French, Hungarian
- Indonesian, Italian, Japanese, Korean, Norwegian Bokmål, Dutch, Polish, Brazilian Portuguese, Romanian
- Russian, Swedish, Thai, Turkish, Ukrainian, Vietnamese, Simplified Chinese, Traditional Chinese

This doesn't change the language agents answer in. Agents usually answer in the language you write in.

## Open

| Setting | Default | What it does |
| --- | --- | --- |
| **Open folders in** | The first app found | The editor or file manager that **Open** in a thread uses |
| **Terminal** | The first one found | The terminal app that opens folders on this computer |
| **Terminal command** | Not installed | Lets you type `parallax` in a terminal to open the app there. **Install** adds it, **Remove** takes it away. |

If the **Terminal command** says its folder isn't on your `PATH`, add the folder it shows, then open a new terminal.

## Notifications

| Setting | Default | What it does |
| --- | --- | --- |
| **System notifications** | On | An alert from your computer when a thread finishes, fails, or needs you while Parallax isn't in front |
| **In-app notifications** | On | A message in the app for the same events |

See [Notifications](/docs/threads/notifications).

## Preferences

| Setting | Default | What it does |
| --- | --- | --- |
| **Clean up dictation** | On | A small model from one of your providers tidies what you dictated. It gets the text and the names of files you mentioned, never the audio. See [Voice](/docs/threads/voice). |
| **Time format** | **System default** | **12-hour** or **24-hour** clock |
| **Send shortcut** | Enter | Whether Enter sends a message, or Cmd+Enter on macOS and Ctrl+Enter on Windows and Linux |

## Updates

| Setting | Default | What it does |
| --- | --- | --- |
| **Download updates automatically** | Off | Downloads a new version as soon as it's out. You still choose when to restart. |
| **Check for provider updates** | On | Looks for new versions of Claude Code and Codex on each computer every 30 minutes |
| **Update providers automatically** | Off | Installs those updates by itself. Running threads keep going. |

See [Updates](/docs/start/updates).
