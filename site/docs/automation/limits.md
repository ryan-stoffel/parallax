---
title: Automation limits
description: All limits on schedules, webhooks, watches, and delegation in one place.
sources: [daemon/src/schedules.rs, daemon/src/pr_watch.rs, daemon/src/delegation.rs, daemon/src/mcp/delegation.rs, daemon/src/agents/wake.rs, relay/src/host.ts, daemon/src/secrets.rs]
---

These limits are built in, and there's no setting for them. They slow an unattended agent down, but they don't cap what it costs. A schedule that runs too often can still use up your plan. See [When the last run is still working](/docs/automation/schedules#when-the-last-run-is-still-working).

## Schedules and webhooks

| Limit | Value |
| --- | --- |
| Shortest interval | 1 minute |
| How late a time of day may still run | 10 minutes |
| Length of a prompt, also after placeholders are filled in | 64 KiB |
| Length of a title | 200 bytes |
| Requests for one webhook | 60 a minute |
| Webhook deliveries of one task that Parallax hasn't handed to a thread yet | 20 |
| Body of a webhook request | 1 MiB |

## Webhooks through Parallax Connect

| Limit | Value |
| --- | --- |
| Requests for one computer | 600 a minute |
| Requests from one sender address to one computer | 120 a minute |
| Time for a request's body to arrive | 10 seconds |
| How long a request is held for a computer that's away | 24 hours |
| Held requests for one webhook | 100 |
| Held requests for one computer | 1,000, and 50 MiB together |
| Time for the computer to answer before a request is held | 10 seconds |

## Pull request watches

| Limit | Value |
| --- | --- |
| How often a pull request is read | Every 2 minutes |
| Updates in a row with only comments before a watch ends | 10 |
| Failed reads in a row before a watch ends | 8 |
| Merges in a row that GitHub refuses because the base branch moved | 3, then the agent is told |

## Delegation

| Limit | Value |
| --- | --- |
| Threads that run at once in shared worktrees, on one computer | 8 |
| Threads created in one request | 20 |
| How long an agent can wait for a task within a turn | 10 minutes by default, 60 at most |
| Wake-ups in a row without a message from you | 100 |

An orchestrator has limits of its own. See [Orchestrator settings](/docs/orchestrators/settings).

## Limits you can't see here

Your provider's usage limits apply to every automated run. So does GitHub's limit on requests, which all threads on a computer share.
