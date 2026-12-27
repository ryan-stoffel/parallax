---
title: Start and follow threads
description: Where new threads work, what's on the screen, and how to answer an agent in the terminal.
sources: [daemon/src/tui.rs, daemon/src/tui/draw.rs, daemon/src/tui/transcript.rs]
---

Type a message and press <kbd>Enter</kbd> to start a thread. Type again to continue it.

## Where a thread works

It depends on the folder you run `parallax` in:

| You run it in | New threads work |
| --- | --- |
| A git checkout | In that checkout itself, not in a worktree. The first message adds the repository to Parallax |
| A worktree Parallax made for a thread | It opens that thread |
| Any other folder | In Chats, without a repository. The screen says why |

> [!WARNING]
> In a git checkout the agent changes your own files, including ones you haven't committed. To give a thread its own copy, start it with `/new` and the name of another repository, or use the app.

`/new acme-web` starts a thread in the repository or project of that name. In any repository other than the one you're in, it gets a [worktree](/docs/git).

A thread keeps running when you open another or quit. If you send a message while the agent is working, it waits and goes out when the turn ends.

## The screen

| Part | What it shows |
| --- | --- |
| Top | The version, the model and effort, the provider and mode, and where the thread works |
| Middle | The conversation. Tool calls in a row are folded into one line |
| Above the prompt | A timer while the agent works, what your next message changes, and the effort |
| Prompt | Where you type |
| Bottom | The model, provider, repository, how full the model's context is, the cost the provider reported, and the mode |

Click a line of tool calls to open it. <kbd>Ctrl O</kbd> opens or closes them all.

## The sidebar

Press <kbd>←</kbd> with an empty prompt, or type `/threads`. It lists your threads under each repository and project, the ones you wrote to last first. A dot marks one that's working. Archived threads and orchestrators aren't listed.

Press <kbd>Enter</kbd> to open a thread, or <kbd>N</kbd> to start one in the selected repository.

## Mention a file

Type `@` and part of a path. The list has the files git knows in the thread's folder, up to 8 matches at a time. <kbd>Tab</kbd> or <kbd>Enter</kbd> completes one.

## Choose the provider, model and mode

`/provider`, `/model`, `/effort` and `/mode` apply from your next message. The line above the prompt shows what will change. A new thread uses the computer's default provider and starts in accept edits.

| Mode | What it's called in the terminal |
| --- | --- |
| Changes files without asking. The provider decides what else to ask about | accept edits |
| The provider decides what's safe | auto mode |
| Is meant to write a plan and not change files | plan mode |
| Asks, except for what the provider holds to be safe, such as commands that only read | ask first |
| Doesn't ask | bypass permissions |

A provider that doesn't support a mode doesn't offer it. [Sandboxes and access levels](/docs/security/sandbox) describes each in detail.

## Answer an approval

When the agent asks, the prompt is replaced by its request:

| Answer | What it does |
| --- | --- |
| Yes | Allows this one |
| Yes, and don't ask again this session | Allows it and what's like it until the agent's session ends. It's shown only for requests that support it |
| No | Refuses it. The agent is told and carries on |

Press the answer's number, or use <kbd>↑</kbd> and <kbd>↓</kbd> and press <kbd>Enter</kbd>. <kbd>Esc</kbd> answers No.

> [!NOTE]
> A question with choices also appears this way, and Yes doesn't tell the agent which choice you want. Answer those in the desktop or phone app.

You can answer from any device. Once one has answered, the request goes away everywhere.
