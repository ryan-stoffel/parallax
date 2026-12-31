---
title: Agents across computers
description: Let an agent on one of your computers start and follow threads on another, and what that allows.
sources: [daemon/src/linked.rs, daemon/src/mcp/thread.rs, daemon/src/mcp/delegation.rs, apps/desktop/src/renderer/settings/AgentsAcrossComputers.tsx, crates/parallax-protocol/src/host.rs]
---

An agent on one of your computers can hand work to another one. Use it to run the Windows tests from your Mac, to build on a faster machine, or to keep a long task off your laptop.

It's off until you turn it on for each computer.

## Before you start

You need:

- Parallax Connect set up on both computers, signed in to the same account. See [Parallax Connect](/docs/computers/connect).
- The repository on both computers, with the same `origin` address. Parallax finds the other copy by it.
- A provider that is signed in on the other computer.

## Turn it on

1. Open **Settings > Computers**.
2. Find the computer that should accept work.
3. Turn on the switch **Agents can work on** followed by its name.

> [!WARNING]
> Agents on your other computers can then run commands on this one as you. Turn it on only between computers that you trust equally.

Turning it on also turns on pairing for that computer. Turning it off closes the access at once.

A line under the switch says what's missing:

| Message | What to do |
| --- | --- |
| Needs updating | Update Parallax on that computer |
| Type the code it shows first, so your agents only work on your own computer | Nothing shows yet that this computer is yours, for example because you signed in on it over SSH. Choose **Enter code** and type its [setup code](/docs/computers/connect#the-setup-code) |
| Needs Parallax Connect | The switch is on, but the computer isn't using Parallax Connect. Set it up there |

The switch also can't be used while the app isn't connected to that computer. Nothing shows under it then. The computer's card above it gives the state.

## Ask for it

```text
Push this branch, then run the test suite on my Windows PC and fix what fails.
```

The agent can list your computers, with their names and whether they're online, and pick one.

## What happens

1. Parallax finds the repository on the other computer.
2. It makes a new worktree there, from the default branch on `origin` or from the branch that the agent names. It fetches that branch first.
3. It starts an ordinary thread there. You can open it from any device that's connected to that computer. Its first message says which computer the work came from.
4. When the thread ends, the thread on the first computer gets its last message and goes on.

Only pushed commits are there, so the agent has to push first. Results come back as the thread's last message, and as whatever it pushes.

The thread uses the accounts and settings of the computer it runs on. It starts with the same permissions as the thread that started it, or stricter ones.

An agent can also send messages to threads on the other computer. Parallax refuses a message to a thread there that has more freedom than the agent's own thread. That includes a thread the agent started there, if you later gave it more access than the agent's own. On one computer, that message is allowed. See [Threads, groups, and memory](/docs/agent-tools/threads-and-memory#permission).

## What can go wrong

If the other computer is offline, unknown, doesn't accept agents, or doesn't have the repository, the agent gets an error. Parallax never runs the work on the first computer instead.

If the other computer drops off later, the first one keeps trying to reach it. This also survives a restart of either one. If the thread never started, the agent is told after about five minutes.

Work that an [orchestrator](/docs/orchestrators/computers) hands to another computer doesn't land on its integration branch.
