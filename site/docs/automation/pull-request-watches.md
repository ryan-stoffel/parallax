---
title: Pull request watches
description: Have an agent react to failed checks, reviews, and conflicts on a pull request, and merge it when it's ready.
sources: [daemon/src/pr_watch.rs, daemon/src/mcp/triggers.rs, daemon/src/pr_write.rs, apps/desktop/src/renderer/WaitingBar.tsx, apps/desktop/src/renderer/waiting.ts]
---

A pull request takes time: checks run, people review, other work lands first. When an agent watches one, its turn ends and Parallax does the waiting. The agent gets a message when there's something to act on.

Use it after an agent opens a pull request, or to look after one that already exists.

## Start watching

Ask the agent:

```text
Watch the pull request, fix failing checks, and answer review comments.
```

```text
Watch https://github.com/acme/acme-web/pull/123 and tell me when it's approved.
```

Agents are told to do this themselves whenever they have to wait for checks or reviews, so you often don't need to ask.

The pull request must be open and on github.com. The thread must not be settled or archived.

## While it watches

The thread shows **Monitoring** in the sidebar, and **Monitoring pull request** above the message box, with the pull request's number. The information button there lists everything that the agent waits on.

**Stop** ends the watch. The pull request stays linked to the thread. If the agent also has commands or subagents in the background, the same button stops those.

You can keep talking to the agent. The watch goes on in the background.

## What wakes the agent

Parallax reads the pull request every two minutes and sends the agent a message when:

- a check fails, including one that failed before and fails again after a rerun
- all required checks pass, or all checks, if none is required
- someone comments, reviews, or edits a comment
- the branch starts to conflict with the branch it merges into

Comments by the GitHub account that Parallax uses don't count, so an agent doesn't wake itself with its own replies. Only comments made after the watch started count. The message lists up to 10 items of each kind and the start of each comment.

News that arrives while the agent is working waits until its turn ends. You don't see Parallax's message in the chat, only what the agent does about it.

> [!WARNING]
> Other people's comments, and the output of their code in check logs, can contain text that tries to give your agent orders. That matters most in a public repository and with full access. Choose an [access level](/docs/threads/access) that fits who can write there.

A push starts the count again: the new commit's checks are news, even if the same ones failed or passed before.

## When it ends

| The watch ends when | |
| --- | --- |
| The pull request is merged or closed | |
| The thread is settled or archived | An orchestrator's watch goes on, and news brings its thread back |
| You press **Stop**, or the agent stops watching | Agents are told to stop before they hand work back to you |
| Ten updates in a row brought only comments | This keeps two bots from answering each other forever. Ask the agent to watch again |
| Eight reads in a row failed | For example, because access to the repository was removed |

If GitHub's limit on requests is used up, the watch waits and then goes on.

## Merge when it's ready

An agent can also have Parallax merge the pull request:

```text
Merge it with squash once it's ready.
```

Parallax checks every two minutes and merges within about two minutes of the pull request being ready. It's ready when:

- it's open, not a draft, and has no conflicts
- at least one check has reported, none has failed, and none is still running
- no GitHub Actions workflow is running for its latest commit
- no review conversation is unresolved
- no reviewer's request for changes stands
- GitHub's own rules for the branch allow it, such as a required approval

Being behind the base branch doesn't stop it, unless the branch's rules on GitHub require it to be up to date.

Parallax merges only the commit that it checked. If someone pushes in between, it checks again. The agent is told the result, or told why GitHub refused.

If the base branch uses a GitHub merge queue, Parallax adds the pull request to the queue instead, and keeps watching until GitHub has merged it.

A waiting merge survives a restart of Parallax. To call it off, press **Stop** or tell the agent.

> [!WARNING]
> No confirmation is shown before the merge. The agent asks for it, and Parallax carries it out when the conditions hold. If you want to decide yourself, tell the agent not to merge, and use the **Merge** button in the app. A repository without checks never counts as ready, so there an agent can't merge this way.

## How it shares GitHub's limit

GitHub limits how many requests your account can make in an hour. Parallax reads each watched pull request once for all the threads that watch it, and shares a recent read among them for 30 seconds. Agents are told not to run their own loops with the GitHub CLI.

See [Pull requests](/docs/git/pull-requests) for linking, reviewing, and merging in the app.
