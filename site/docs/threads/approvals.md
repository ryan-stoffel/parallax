---
title: Approvals and questions
description: Answer an agent's permission requests and questions, and allow a kind of action for the rest of a session.
sources: [apps/desktop/src/renderer/Approval.tsx, apps/desktop/src/renderer/Question.tsx, daemon/src/agents/approvals.rs, apps/desktop/src/renderer/Secret.tsx]
---

An agent stops and asks when it needs permission for an action, or a decision from you. The request is pinned over the message box, the thread's row in the sidebar says **Needs you**, and you get a [notification](/docs/threads/notifications). What it has to ask for depends on the thread's [access level](/docs/threads/access).

A request waits until you answer. There is no time limit.

## Permission requests

A card headed **Needs approval** shows what the agent wants to do: the command, the change to a file, or the address of a page. Long ones fold. Choose **Show all** to read everything before you decide.

| Button | What it does |
| --- | --- |
| **Approve** | Allows this one action |
| **Always allow** | Allows it, and everything that matches the rules listed under **Always allow adds**, for the rest of the session. Read the rules first, because they can cover more than this one action. The agent can ask again after its program restarts. The button shows only when the provider offers such rules. |
| **Deny** | Refuses it. You can add a note, such as what to do instead, and the agent goes on with that in mind. |

When several requests wait, the card counts them, such as `1 of 3`, and shows the next one after you answer. Requests from an agent's own subagents, and from an orchestrator's agents, show in the same place.

After you answer, the transcript keeps a line with the decision, who made it, and when.

### Requests to use an app

When an agent wants to control an app on the computer, the card asks for that app.

| Button | What it does |
| --- | --- |
| **Allow** | Allows the app for this thread |
| **Always allow** | Allows it for every thread until you remove it in **Settings > Computer use** |
| **Deny** | Refuses it |

See [What asks you first](/docs/agent-tools#what-asks-you-first).

### Plans

An agent in Plan mode ends with a plan and asks about it.

- **Approve plan** lets it start the work.
- **Keep planning** sends it back. Write what should change if you know.

## Questions

An agent can ask you to choose. The question opens over the message box with numbered options.

1. Pick an option with the mouse, its number key, or the arrow keys. **Recommended** marks the one the agent suggests.
2. Or write your own answer under **Something else**.
3. Choose **Next** for the next question, and **Send** after the last.

**Choose any** means you can pick more than one. **Skip** lets the agent go on without an answer.

You can fold the question to read the thread first. It stays as a line over the box.

## Secrets

An agent can ask for a password or token it needs for a command. A card lets you type the value, paste a `.env` file, or choose a file, and it isn't added to the conversation. Secrets you saved in **Settings > Secrets** need no card: agents use them by name without asking. Neither works on a Windows computer. See [Secrets](/docs/agent-tools/secrets).

## Requests that end without you

| Line in the transcript | What happened |
| --- | --- |
| **Withdrawn** | The agent stopped waiting, or its turn ended |
| **Denied**, when the run was stopped | You stopped the thread while it asked |
| **Denied**, when plxd stopped | `plxd` restarted while it asked. Ask the agent to try again. |
