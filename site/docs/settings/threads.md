---
title: Threads
description: What a new thread starts with, how threads are named, and when they go on by themselves.
sources: [apps/desktop/src/renderer/settings/ThreadSettings.tsx, apps/desktop/src/renderer/prefs.ts, daemon/src/naming.rs]
---

Open **Settings > Threads**.

## New threads

What the message box of a new thread is set to. You can change each one there before you send. A repository can have its own defaults in [Projects](/docs/settings/projects).

| Setting | Default | What it does |
| --- | --- | --- |
| **Computer** | This computer | The computer a new thread starts on, while it's connected |
| **Model** | The first one you can use | The model a new thread starts on |
| **Reasoning** | High | How hard the model thinks, with its context window and fast mode where it has them |
| **Permissions** | **Auto-accept edits** | What the agent may do without asking. See [Access levels](/docs/threads/access). |
| **Legacy Plan mode** | Off | Lists **Plan** in the access menu. Threads already in Plan keep it either way. |

## Text generation

| Setting | Default | What it does |
| --- | --- | --- |
| **Naming model** | GPT-6 Luna on Codex, with low reasoning | Names a new thread and its branch from your first message, which goes to this model's provider, also if the thread runs on another one. Only Claude Code and Codex models can do this. |
| **Thread title instructions** | Empty | What the naming model should keep to, such as a language or a style |
| **Response streaming** | As it's written | Whether you see text as it's written, a paragraph at a time, or only when the response is done |

If the naming model isn't available on the thread's computer or fails, Parallax tries a small model of the thread's own provider, if that's Claude Code or Codex. If that fails too, the thread keeps a name made from your first words.

## Resuming threads

| Setting | Default | What it does |
| --- | --- | --- |
| **Resume after a usage limit** | Off | A thread that a usage limit stopped goes on once the limit resets. Each thread's menu can override it. |
| **Continue threads after restarts** | Off | A thread that was working when `plxd` restarted, for example for an update, is told to go on |

Both are kept on each computer. See [Usage limits](/docs/threads/usage-limits).

## Import

**Import sessions** brings in past sessions of Claude Code, Codex, and Cursor. **Import chats** brings in an export from ChatGPT or Claude. See [Import](/docs/start/import).
