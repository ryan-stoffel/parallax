---
title: Questions and autonomy
description: How subagents ask questions, which ones the orchestrator answers for you, and how to change an answer.
sources: [daemon/src/methods/question.rs, daemon/src/mcp/question.rs, daemon/src/agents/orchestrator.md, apps/desktop/src/renderer/OrchestratorPermission.tsx, apps/desktop/src/renderer/OrchestratorHome.tsx]
---

A subagent that isn't sure of something asks a question and keeps working. It says which answer it's assuming and goes on with that, so it doesn't have to wait for you. Autonomy decides who answers: you, or the orchestrator on your behalf.

## Autonomy

| Level | What the orchestrator answers | What reaches you |
| --- | --- | --- |
| **Ask me** | Nothing | Every question |
| **Routine** (default) | What memory or the code clearly settles, such as a convention the repository already follows | The rest, including choices that change what users see, new dependencies, and breaking changes |
| **Full** | Everything it can justify from your goal, its notes, and the code | Only what it can't justify |

In **Ask me**, Parallax enforces the level: it refuses an answer from the orchestrator and sends the question to you without waking it. In **Routine** and **Full**, the level is an instruction the orchestrator follows with its own judgement.

### Change it

Open the orchestrator's menu and choose **Autonomy…**, or go to **Settings > Orchestrators**, choose the orchestrator, and change **Autonomy** under **General**.

- When you switch to **Ask me**, questions the orchestrator hadn't answered yet come to you.
- The orchestrator reads its new level the next time its process starts.

## Answer a question

A question that reaches you shows in the **Orchestrator** tab under **Needs you**, with the subagent's assumption.

- **Keep its pick** confirms the assumption. The subagent isn't interrupted.
- To choose something else, type it under **Or answer something else** and click **Send answer**. The subagent gets your answer as a message and changes course.

You can answer hours later. The subagent may have finished by then, and your answer resumes it.

## Check what was answered for you

Every answer the orchestrator gives is kept, and you can change it later. If your answer differs from what the subagent was told, the subagent gets a message with the new one.

If the orchestrator keeps asking you the same kind of question, tell it the rule and ask it to remember. With **Routine**, it answers from memory the next time.

## Questions the orchestrator asks you

The orchestrator also asks you things in its own chat, for example when your request can be read two ways. Those are ordinary messages, and autonomy doesn't change them.

## Limits

A question, an assumption, and an answer can each be up to 4 KiB. Only subagents in an orchestrator ask this way. An ordinary thread asks you in its own chat. See [Questions](/docs/agent-tools/questions).
