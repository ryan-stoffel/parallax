---
title: Questions
description: Which agents can ask you to choose, how to answer, and what happens to a question you leave.
sources: [apps/desktop/src/renderer/questions.ts, apps/desktop/src/renderer/Question.tsx, daemon/src/backend/codex/app_server.rs, daemon/src/backend/opencode.rs, daemon/src/mcp/question.rs]
---

An agent that needs a decision can stop and ask. You get a panel over the message box with the choices, and your answer goes back to the agent, which continues.

How to answer, with the mouse or the keyboard, is in [Approvals and questions](/docs/threads/approvals#questions).

## Which agents can

| Provider | How it asks |
| --- | --- |
| Claude Code | The panel |
| Codex | The panel |
| OpenCode | As a normal message. Parallax turns its question tool off, since it has no panel for it |
| Cursor and others | As a normal message |

A question in a normal message ends the agent's turn. Answer by sending a message.

The agent decides when to ask. If you want it to ask more, say so:

```text
Ask me before you choose a library.
```

## While it waits

- The thread counts as one that needs you, in the sidebar and in notifications.
- Nothing runs in that thread until you answer. Parallax sets no time limit.
- **Skip** tells the agent to go on without an answer.
- If the turn stops first, for example because you stop it, the question is closed.

## In an orchestrator

Threads that work for an [orchestrator](/docs/orchestrators) have a second way. They ask the orchestrator, say what they assume, and go on working. The orchestrator answers for you or passes the question on to your inbox. If the answer differs from what the thread assumed, it's told. See [Questions](/docs/orchestrators/questions).
