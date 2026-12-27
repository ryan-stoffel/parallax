---
title: Plans and goals
description: Follow an agent's task list, review a proposed plan, and give an agent a goal to work toward.
sources: [apps/desktop/src/renderer/Plan.tsx, apps/desktop/src/renderer/Goal.tsx, daemon/src/backend/codex/app_server.rs, daemon/src/backend/commands.rs]
---

For longer work, an agent can keep a list of steps, propose a plan before it starts, or keep going until a goal is met. Parallax shows each of them over the message box.

## The task list

When an agent writes a list of steps, a strip over the message box shows the step under way and how many are done, such as `3 of 7`. Choose it to see every step.

The transcript has a line where the list was made and one for each update. The strip goes away when the turn ends.

The agent decides when to make a list. If you want one, ask for it.

## Proposed plans

In [Plan mode](/docs/threads/access#plan-mode), the agent reads and thinks without editing files, then proposes a plan as a card in the transcript. Choose **Show full plan** if it's folded. Then choose **Approve plan** or **Keep planning** over the message box.

In any other access level, ask for a plan in your message: "Write a plan first and wait for my OK."

## Goals

A goal keeps an agent working through as many turns as it takes. While it works, a strip reads **Pursuing goal** with the goal's text.

In a Codex thread:

1. Type `/goal`, a space, and what should be true at the end, such as `/goal every test in packages/api passes`.
2. Send it.

Codex answers with the goal and starts. It begins new turns by itself until the goal is met. **Stop** clears the goal.

Claude Code has a goal command of its own. If your version has it, it shows in the `/` menu.

> [!NOTE]
> A goal can use a lot of your plan, because nobody is there to say "that's enough". Write one that can be checked.
