---
title: Glossary
description: Short meanings for the words used in Parallax and in these docs.
sources: [docs/PLAN.md, docs/decisions/0093-orchestrator-threads-and-projects.md, apps/desktop/src/i18n/locales/en.json, apps/desktop/src/renderer/catalog.ts, daemon/src/relay.rs]
---

| Term | Meaning |
| --- | --- |
| Access level | What an agent may do without asking you, from Supervised to Full access. See [Access levels](/docs/threads/access) |
| Account | Your Parallax account, which connects your own computers and devices. It isn't an account with an AI provider |
| ACP | Agent Client Protocol, an open way for apps to talk to coding agents. Parallax can run agents that support it |
| Agent | A program such as Claude Code or Codex that works on your code with an AI model |
| Approval | Your answer when an agent asks before it does something. Also, allowing a new device to reach your computers |
| Approved device | A phone, computer or browser you allowed to reach a computer. A phone or computer signed in to your account needs that only where you [require approval](/docs/computers/devices#require-approval-for-new-devices) |
| Checkpoint | A saved state of a thread's files at each turn, so you can see or undo what the turn changed |
| Computer | Any machine that runs `plxd`, which can run agents for you. Called a host in the code and in `plx` |
| Direct connection | A connection between two computers over the internet that doesn't go through the relay |
| Guest link | A link that lets someone follow one thread in a browser for up to 24 hours |
| Host id | A computer's address on the relay, made from its public key |
| Login service | What keeps `plxd` running and starts it again after a restart |
| MCP | Model Context Protocol, how an agent gets extra tools |
| Nightly | A build of the newest code |
| Orchestrator | A thread that plans a larger job and gives parts of it to other agents. See [Orchestrators](/docs/orchestrators) |
| Pairing | Letting a device in on the same network with a 6-character code, without an account |
| Parallax Connect | The feature that lets your devices reach a computer from anywhere, through the relay |
| Publish | To let your devices reach a computer through Parallax Connect |
| `plx` | The [command](/docs/reference/plx) that sets up and checks a computer |
| `plxd` | The [program](/docs/reference/plxd) that runs agents and keeps threads |
| Project | A group of threads with shared instructions and files |
| Provider | The maker of an agent, or the service that runs its model, such as Claude Code or Codex. See [Providers](/docs/providers) |
| Relay | The server at `relay.parallax.codes` that passes encrypted connections between your devices |
| Route | One way to reach a computer, such as an address on your network, a direct connection or the relay |
| Setup code | A 6-digit code on a new computer's screen. Typing it on another device lets that device in |
| Stable | A nightly that was chosen for a standard release |
| Subagent | An agent that another agent started for a part of its task |
| Tailnet | Your private network in Tailscale |
| Thread | One conversation with an agent, usually about one task |
| Turn | One message from you, and everything the agent does until it's finished with it |
| Worktree | A second working copy of a git repository, so an agent's changes stay apart from yours. See [Git](/docs/git) |
