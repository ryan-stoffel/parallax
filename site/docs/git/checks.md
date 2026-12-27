---
title: Checks and CI logs
description: Follow a pull request's checks, read the error lines of a failed one, rerun it, or have the agent fix it.
sources: [apps/desktop/src/renderer/pr/CheckGroup.tsx, apps/desktop/src/renderer/pr/PullRequestView.tsx, daemon/src/ci_logs.rs, daemon/src/pr_write.rs]
---

Checks are the tests and builds that GitHub runs for a pull request. Parallax shows them in the pull request's **Summary**, grouped by workflow, with the time each one took.

## See the checks

Click the checks row in the status box to open the list. Each check shows whether it passed, failed, runs, waits, or was skipped. **Required** marks the ones that GitHub needs before a merge.

## Read a failed check

Click a failed check. Parallax reads its log and shows the lines that matter: the ones that mention an error, a failure, or a panic, with a few lines around them. If no line does, you see the end of the log.

The excerpt is at most 8 KB. For the full log, choose **Open on GitHub**.

This works for GitHub Actions. Checks by other services show their state and a link, and no log.

## Fix it

**Fix in this thread** sends the thread's agent a message with the check's name and the pull request. The agent reads the log, fixes the cause, and pushes. The message is sent right away.

> [!WARNING]
> A log holds whatever the code under test prints, so in a pull request from someone else it can contain text that tries to give the agent orders. Choose an [access level](/docs/threads/access) that fits.

To have an agent react to every failure without you, use a [watch](/docs/automation/pull-request-watches).

## Run it again

- **Re-run failed**, on a workflow, runs all its failed jobs again.
- To run a single job, point at its finished check and click the icon with the round arrow.

Your GitHub account needs write access to the repository. Only GitHub Actions can be rerun from here.

## How logs are read

Parallax reads each failed job's log once and keeps the excerpt in its data folder for about seven days. Your agents and the app share it, so ten threads that look at the same failure cost one request. A job that you rerun has a new log.

If you've used up GitHub's limit on requests, the error says when it's reset.
