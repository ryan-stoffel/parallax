---
title: The message box
description: Write, format, send, and stop messages, and use the menus that open on /, @, and #.
sources: [apps/desktop/src/renderer/Composer.tsx, apps/desktop/src/renderer/ComposerUsage.tsx, apps/desktop/src/renderer/Cite.tsx, daemon/src/backend/commands.rs, apps/desktop/src/renderer/settings/GeneralSettings.tsx]
---

The message box, also called the composer, is where you write to an agent. It sits at the bottom of a thread and in the middle of New thread. Under the text are the pickers for the model, the reasoning, and the access level, then the buttons for files, voice, and Send.

On this page, <kbd>Mod</kbd> is <kbd>Cmd</kbd> on macOS and <kbd>Ctrl</kbd> on Windows and Linux.

## Send, queue, and stop

| Key | While the agent is idle | While the agent works |
| --- | --- | --- |
| <kbd>Enter</kbd> | Sends | Queues the message for the next turn |
| <kbd>Mod</kbd>+<kbd>Enter</kbd> | Sends. On New thread, starts the thread in the background | Steers: gives the message to the agent now |
| <kbd>Shift</kbd>+<kbd>Enter</kbd> | New line | New line |
| <kbd>Escape</kbd> | | Stops the turn |

In a code block, <kbd>Enter</kbd> adds a line and <kbd>Mod</kbd>+<kbd>Enter</kbd> sends.

To make <kbd>Enter</kbd> a new line everywhere, change **Settings > General > Send shortcut**. Then <kbd>Mod</kbd>+<kbd>Enter</kbd> sends, and <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> steers or starts in the background.

While the agent works and the box is empty, the Send button is a **Stop** button. If you stop before the agent answered, your message goes back into the box so you can change it. You can also use the pencil on your last message to edit it before the agent answers. See [Queue and steer](/docs/threads/queue).

## Earlier messages and unsent text

- In an empty box, <kbd>Up</kbd> and <kbd>Down</kbd> step through the messages you sent in this thread.
- Text you leave in a thread's box is still there when you come back to the thread.

## Formatting

The box formats Markdown as you type, and the agent gets Markdown.

| Type | Get | Shortcut |
| --- | --- | --- |
| `**text**` | Bold | <kbd>Mod</kbd>+<kbd>B</kbd> |
| `*text*` | Italic | <kbd>Mod</kbd>+<kbd>I</kbd> |
| `~~text~~` | Strikethrough | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> |
| `` `text` `` | Code | <kbd>Mod</kbd>+<kbd>E</kbd> |
| `- ` | Bulleted list | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>8</kbd> |
| `1. ` | Numbered list | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>7</kbd> |
| `[ ] ` | Task list | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>9</kbd> |
| `> ` | Quote | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>, which by default opens the browser too |
| `# ` to `###### ` | Heading | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>6</kbd> |
| ` ``` ` and a space | Code block | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> |

To send exactly what you type, turn off **Settings > Appearance > Rich text composer**. The formatting shortcuts then do nothing.

Pasted text comes in as plain text. Text you copied from the box itself keeps its formatting.

## Commands: /

Type `/` at the start of a word. The menu has two groups:

| Group | What it lists |
| --- | --- |
| **Controls** | The pickers under the box, for the keyboard |
| **Commands and skills** | The commands and skills the provider reports for this folder, such as your own Claude Code skills |

The controls are:

| Command | What it does |
| --- | --- |
| `/model` | Opens the model menu |
| `/effort` | Opens the reasoning menu |
| `/fast` | Turns fast mode on or off, where the model has it |
| `/permissions` | Opens the access menu |

A command you pick from **Commands and skills** goes to the agent as part of your message. Which ones exist depends on the provider and on your own setup. Two that Parallax knows about:

- `/compact` replaces the conversation so far with a summary, in Claude Code and Codex threads.
- `/goal` gives Codex a goal to work toward. See [Plans and goals](/docs/threads/plans-and-goals#goals).

## Mentions: @ and #

Type `@` at the start of a word to name something. Keep typing to filter.

| Group | What picking one does |
| --- | --- |
| **Computers** | Names one of your computers, so the agent can run work there. That computer must allow it. |
| **Models** | Asks the agent to hand that model its part of the work. See [Subagents](/docs/threads/subagents#name-a-model). |
| **Threads** | Attaches another thread's conversation. See [Attach a thread](/docs/threads/attachments#attach-a-thread). |
| **Files** | Names a file in the thread's folder by its path. |

Type `#` to name one of the thread's pull requests.

One message takes up to eight threads, eight computers, eight models, and eight threads from other computers.

## Quote the agent

1. Select text in a reply.
2. Choose **Cite**.
3. Write a comment if you want to, and choose **Save**.

The box gets a card with the quote and your comment. The agent receives the text as a Markdown quote with your comment under it.

## Context and usage

The ring by the attach button fills as the model's context fills. It turns amber at 75% and red at 90%. Hover over it, or choose it, to see:

| Row | Meaning |
| --- | --- |
| Context | How much of the model's context the last request used |
| **Output speed** | Tokens per second in the last turn, where the provider reports enough to work it out |
| **Cache hit** | The share of the last request's input that came from the provider's cache |
| **Tokens** | Input and output of the whole thread, subagents included |
| **API cost** | What those tokens cost at API prices, where the provider reports it. A subscription isn't billed per token. |

**Compact context** in the same card summarizes the conversation now. Claude Code and Codex threads have it.

A long Claude thread that has been quiet for an hour costs a lot to continue, because Claude's cache of it has expired. When such a thread holds 200,000 tokens or more, a button reading **Compact** shows beside Send. Unless you choose it, so that it reads **Keep**, your next message first replaces the conversation in the agent's memory with a summary. The transcript stays as it is.

## Problems

- **Loading commands…** stays for a moment. The provider's program has to start before it can list its commands.
- A computer in the `@` menu is dimmed. The line under it says why: its `plxd` is too old, or it doesn't let agents work there. You change that on that computer in **Settings > Sharing & access**.
