---
title: Report a bug
description: What to put in a bug report, and what to leave out.
sources: [.github/ISSUE_TEMPLATE/bug-report.yml, .github/ISSUE_TEMPLATE/config.yml, apps/desktop/src/renderer/settings/AboutSettings.tsx, CONTRIBUTING.md, SECURITY.md]
---

Bugs are reported as [issues on GitHub](https://github.com/ryan-stoffel/parallax/issues). You need a GitHub account.

> [!WARNING]
> Issues are public. A security problem goes in a [private report](/docs/security/report) instead.

1. Search the [issues](https://github.com/ryan-stoffel/parallax/issues) for your problem. If it's there, add what's different for you.
2. In the app, open **Settings > About** and choose **Report a bug**. It opens the form with your version filled in. Without the app, [open the form](https://github.com/ryan-stoffel/parallax/issues/new?template=bug-report.yml) yourself.
3. Fill in the form, one problem per report.

| Field | What to write |
| --- | --- |
| What happened | What you saw, with the exact message |
| What you expected | What should have happened |
| Steps to reproduce | The fewest steps that show it, from opening Parallax |
| Screenshots or a recording | The problem itself |
| Parallax version | From **Settings > About** |
| OS | The system and its version. If the agent ran on another computer, that one too |
| Agent and provider | Such as Claude Code with a Claude subscription |
| Logs | Lines from around the time it happened. See [Logs](/docs/help/logs) |

## What to leave out

- Code and thread text you don't want others to read
- API keys, tokens, setup codes and guest links
- Names and addresses of your computers, and the path of your home folder

## Let an agent write it

The [doctor](/docs/help/doctor) collects the versions and recent errors, and can hand them to an agent that files the issue. Read the report before it's posted.

## Questions and ideas

Ask questions in [Q&A](https://github.com/ryan-stoffel/parallax/discussions/categories/q-a), and suggest features in [Ideas](https://github.com/ryan-stoffel/parallax/discussions/categories/ideas).
