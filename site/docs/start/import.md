---
title: Import past sessions
description: Bring sessions from the Claude, Codex, and Cursor apps, and chats from ChatGPT and Claude exports, into Parallax.
sources: [apps/desktop/src/renderer/ImportSessions.tsx, daemon/src/importer.rs, daemon/src/importer/cloud.rs, apps/desktop/src/renderer/settings/ThreadSettings.tsx]
---

Parallax can turn past work from other apps into threads, so you can search and continue it. There are two kinds of import:

- **Import sessions**: coding sessions from the Claude, Codex, and Cursor desktop apps, and from Remote Control.
- **Import chats**: conversations from a ChatGPT or Claude data export.

Importing only reads the other apps' files. It changes nothing in them.

## Import sessions

1. Open **Settings > Threads** and find **Import**.
2. Next to **Import sessions**, open the import window.
3. If you use more than one computer, pick the one that has the sessions.
4. Filter by app or by Remote if the list is long.
5. Select sessions one by one, or choose **Select all**.
6. Choose the import button, which shows how many you picked.

Sessions you imported before are marked **Imported**. Importing one again finds the same thread instead of making a second one.

### Where sessions come from

| Source | What Parallax reads |
| --- | --- |
| Claude | Claude Code sessions of the Claude desktop app on that computer |
| Codex | Sessions in `~/.codex`, or in `CODEX_HOME` if it's set |
| Cursor | Conversations in the Cursor app's own database |
| Remote | Claude Code Remote Control sessions on your Claude account, found with your Claude Code sign-in |

## Import chats

First ask the vendor for your data:

- ChatGPT: in ChatGPT, open Settings, then Data controls, then Export data. You get a `.zip` file.
- Claude: in Claude, open Settings, then Privacy, then Export data.

Then, in **Settings > Threads**, open **Import chats**, choose the file, and pick the chats to bring in.

## After an import

- Imported threads go to **Archived** in the sidebar.
- No agent runs until you send a message.
- A session that worked in a repository's folder continues in that folder. Chats, and sessions from other folders, have no repository.
- A Remote Control session stays on claude.ai. Your messages in the thread go to that session.
- If a Remote Control session belongs to a GitHub repository that this computer doesn't have, Parallax clones it into your home folder. If git can't clone it, the thread has no repository.
- A Codex session resumes as the same session. A Claude Code session resumes only when the thread works in the session's own folder. Otherwise the agent starts a new session and gets the earlier conversation as text.

## Limits

- Only your messages and the agent's replies are imported, not its tool calls. Changes the other app made are in your files or branches already.
- The Codex import lists sessions that the Codex or ChatGPT app started, not ones you started with `codex` in a terminal.
