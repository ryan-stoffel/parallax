---
title: Landing work
description: How finished subagents' work is combined on the integration branch, checked, and turned into a pull request.
sources: [daemon/src/methods/land.rs, daemon/src/worktree/landing.rs, daemon/src/worktree/integration.rs, daemon/src/worktree/checks.rs, daemon/src/mcp/land.rs, apps/desktop/src/renderer/OrchestratorHome.tsx, apps/desktop/src/renderer/settings/OrchestratorSettings.tsx, apps/mobile/src/OrchestratorInbox.tsx]
---

Landing takes a subagent's finished branch and adds it to the orchestrator's integration branch as one commit. The integration branch collects the work of all subagents, so you can test it together and open one pull request from it. Your own checkout and your base branch aren't touched.

## The integration branch

Each orchestrator with a repository has one integration branch, named `parallax/` followed by the orchestrator's name in lowercase with hyphens. An orchestrator called "Billing revamp" gets `parallax/billing-revamp`. If that branch exists already, a short code is added to the end.

Parallax cuts it from your remote's default branch when you create the orchestrator. The form has no field for another one.

You can change the **base branch** later, in the branch menu under the composer or in **Settings > Orchestrators**. That doesn't move the integration branch. It changes which branch is merged in from then on. The base must be a branch, local or remote. A tag or a commit isn't accepted.

New subagents start from the integration branch's latest commit, so they build on what has landed.

## Approval

A finished subagent lands in one of two ways, set by **Land automatically** in the orchestrator's settings.

| **Land automatically** | What happens when the orchestrator queues finished work |
| --- | --- |
| Off (default) | It waits, and shows under **Needs you** as "ready to land, waiting for your approval" |
| On | It lands in its turn, without asking you |

Waiting work has three buttons on its row under **Needs you**, in the [Orchestrator tab](/docs/orchestrators/inbox) or in the orchestrator's inbox on your phone:

| Button | What it does |
| --- | --- |
| **Land** | Approves it. It lands in its turn |
| **See changes** | Opens the subagent and what its branch changes since it was cut |
| **Send back** | Asks what it should change, and sends your note to the subagent. The work is queued again when it's done |

Once you've answered on one device, the row leaves **Needs you** on all of them.

To turn automatic landing on:

1. Open **Settings > Orchestrators** and choose the orchestrator.
2. Under **Git**, turn on **Land automatically**.

Work that was already waiting keeps waiting. A line under the switch says how much there is, and **Land now** lands all of it.

## What happens when work lands

Parallax lands one subagent at a time, oldest first:

1. If the base is a remote branch, such as `origin/main`, it fetches it. If the fetch fails or takes more than two minutes, it uses what it fetched last. A local base branch is used as it is. If the base has moved, Parallax merges it into the integration branch first.
2. It merges the subagent's branch as a single commit, titled with the first line of its task.
3. It runs your [checks](#checks), if you set any.
4. If they pass, the integration branch moves to the new commit, and the orchestrator and you are told.

The merge and the checks run in a separate worktree in Parallax's data folder, so nothing changes in your checkout while they run. Commits use your git name and email, so both must be set in git. They aren't signed, and your git hooks don't run.

## Checks

Checks are one shell command that must succeed after each landing, such as `cargo test --workspace` or `npm run lint && npm test`. Without one, a clean merge is enough.

The orchestrator looks for the right command in your repository and proposes it once. A proposed command never runs until you save it:

1. Open **Settings > Orchestrators** and choose the orchestrator.
2. Under **Checks**, type the command in **Checks command**, or copy the one it proposed.

| Detail | Value |
| --- | --- |
| Where it runs | The repository's root, in the integration worktree |
| Shell | `sh -c` on macOS and Linux, `cmd /C` on Windows |
| Time limit | 30 minutes, then it's stopped and counts as failed |
| Passes when | It exits with 0 |
| Longest command | 4,096 bytes |

The command runs with the `PATH` from your login shell and a short list of other variables. A token that's only set in your shell isn't passed on.

A fresh worktree has no installed dependencies, so include the install step if your checks need it, for example `npm ci && npm test`.

## When landing fails

| Problem | First time | Second time |
| --- | --- | --- |
| It conflicts with what landed before it | Parallax starts the merge in the subagent's worktree and asks it to resolve the conflict. It's queued again when it's done. If the subagent is working at that moment, it goes to **Needs you** instead | It goes to **Needs you** |
| The checks fail | The work comes off the integration branch, and the subagent gets the end of the output to fix. It's queued again when it's done | It goes to **Needs you** |
| The resolution leaves conflict markers in a file | It goes to **Needs you** | |
| The base branch conflicts with the integration branch, or fails the checks | It goes to **Needs you**, and the subagent's work still lands without the new base | |

With **Land automatically** off, work that comes back needs approval again.

For anything in **Needs you**, open the subagent and tell it what to do, or tell the orchestrator.

## What can't land

The orchestrator's own chat never lands, and neither does a subagent that hasn't finished, that changed nothing, or that was started only to explore.

## Turn it into a pull request

Parallax doesn't open a pull request by itself. Ask the orchestrator:

```text
Push the integration branch and open a pull request into main. Summarize what each task changed.
```

It uses the GitHub CLI on the orchestrator's computer. See [Connect GitHub](/docs/git/github). The pull request then shows in the side panel's **Pull requests** view.

You can also use the branch from a terminal, as any other branch:

```sh
git switch --detach parallax/billing-revamp
git push -u origin parallax/billing-revamp
```

Git doesn't let two worktrees have the same branch checked out, and Parallax holds this one, which is why the first command uses `--detach`.
