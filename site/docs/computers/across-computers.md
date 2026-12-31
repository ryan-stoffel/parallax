---
title: Work across computers
description: Move a thread to another computer, let Parallax pick the computer for new threads, and let agents hand work to each other's computers.
sources: [apps/desktop/src/renderer/MoveThread.tsx, apps/desktop/src/renderer/Sidebar.tsx, apps/desktop/src/renderer/loadBalancer.ts, apps/desktop/src/renderer/settings/AgentsAcrossComputers.tsx, daemon/src/methods/host.rs, docs/decisions/0104-move-a-thread.md]
---

Your sidebar shows threads from every connected computer. This page covers three ways they work together: moving a thread, spreading new threads out, and letting agents use another computer.

## Move a thread to another computer

Moving takes a conversation from the computer it runs on to another one and carries on there.

1. Wait for the current turn to finish. A running thread can't move.
2. In the sidebar, open the thread's menu and choose **Move to another computer…**.
3. Pick a computer and choose **Move here**.
4. If that computer doesn't have the repository, choose **Clone and move**.
5. When it's done, choose **Open thread**.

The copy on the first computer is archived, not deleted.

### What moves

| Part | What happens |
| --- | --- |
| The conversation | Copied, without its pictures. The oldest part of a very long one stays on the first computer |
| The code | Copied into a new worktree: commits, staged and unstaged changes, deletions, and new files. The window lists new files git doesn't track yet |
| Files that git ignores, such as `.env` | Stay on the first computer |
| The agent's own session | Doesn't move. Your next message starts a new session that is given the conversation so far |

### What it needs

- Both computers connected to this app.
- For a thread in a repository: a remote named `origin` that the other computer can reach.
- The provider installed and signed in on the other computer.

> [!NOTE]
> Moving a thread doesn't push anything, unless one of the computers has an older version of Parallax. Then its changes have to be committed, and its branch is pushed to `origin`.

If a step fails, the window says why. **Try again** starts over and doesn't make a second copy of the thread. If you send a message or change a file while the thread moves, it stays on the first computer, and **Try again** moves it with the change. An orchestrator can't be moved this way.

## Let Parallax pick the computer

The **Load Balancer** starts each new thread on the computer with the most room. It appears in **Settings > Computers** once you have two or more computers, and it's off until you turn on **Balance new threads across my computers**.

It looks at each computer's free processor time, free memory, number of cores and running agents. You steer it with two settings for each computer:

| Setting | Default | Meaning |
| --- | --- | --- |
| How often | **Normal** | **Prefer** doubles the computer's score. **Less often** halves it |
| The switch | On | Off leaves the computer out. You can still pick it yourself |

A computer is skipped when it's offline, left out, at 95% or more of its processor or memory, doesn't have the repository, can't run the provider you chose, or doesn't answer within 3 seconds. If none qualifies, Parallax asks you to pick one.

Your own choice always wins. After you pick a computer by hand, **Let the Load Balancer choose** in the same menu hands it back.

It only places new threads. It doesn't move ones that exist, and it doesn't apply on your phone. A draft that mentions a file with `@`, or has a thread attached, stays on the computer it's written on.

## Let agents work on another computer

**Agents can work here** lets agents on your other computers run commands on this one, as you. An agent on your laptop can then hand a task to your desktop, or read a thread there. It's off until you turn it on.

On the computer that should receive the work:

1. Open **Settings > Sharing & access**.
2. Turn on **Agents can work here** and choose **Allow**.

From another computer, open its card in **Settings > Computers** and use the switch there.

It needs Parallax Connect on both computers. Turning it on also turns on **Network access**, and turning that off turns this off too. A server you signed in over SSH [needs its setup code typed first](/docs/computers/connect#compare-a-code-or-type-one).

> [!WARNING]
> An agent that's allowed in can do whatever you can on this computer. If an agent on one computer is misled by something it reads, it can reach every computer that has this on.

To stop one computer's agents, choose **Revoke** on its entry in **Devices with access**. They stay out until you turn the setting off and on again, or remove that computer from your account and set it up again.

[Agent tools](/docs/agent-tools) describes what agents can do with it.

## Things that stay on one computer

- Provider sign-ins and API keys.
- Repositories. Parallax doesn't copy or clone them for you.
- [Worktrees](/docs/git) and the files in them.
- Schedules, which run on the computer that holds them.
