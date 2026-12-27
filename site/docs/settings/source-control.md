---
title: Source control and Issue trackers
description: Sign in to GitHub, choose how pull requests open and merge, and connect Linear and Jira.
sources: [apps/desktop/src/renderer/settings/SourceControlSettings.tsx, apps/desktop/src/renderer/settings/IssueTrackerSettings.tsx, apps/desktop/src/renderer/settings/TrackerSetupDialog.tsx, apps/desktop/src/renderer/prefs.ts]
---

## Source control

Parallax works with pull requests through the GitHub CLI, `gh`, on each computer. How that works is in [Connect GitHub](/docs/git/github).

### Hosting

This part of **Settings > Source control** shows each computer's GitHub sign-in.

1. Choose **Install** if the computer has no `gh`.
2. Choose **Sign in**. Parallax shows a one-time code.
3. Choose **Copy**, then **Open GitHub**, and enter the code there.

If you're already signed in to `gh` on that computer, there's nothing to do.

### Pull requests

| Setting | Default | What it does |
| --- | --- | --- |
| **Open pull requests in** | **System browser** | Where **Open on GitHub** goes. The other choice is **Side panel browser**. |
| **Click a pull request link to** | **Open in Parallax** | What a click on a thread's pull request does. Cmd-click on macOS and Ctrl+click on Windows and Linux do the other. |
| **Merge method** | **Repository's first** | What the merge box starts on: **Squash and merge**, **Create a merge commit**, or **Rebase and merge**, where the repository allows it |
| **Delete branch on merge** | On | Whether the merge box's option to delete the branch starts checked |

## Issue trackers

**Settings > Issue trackers** connects the accounts that Parallax reads your issues with. The **Issues** page lists the open ones assigned to you.

| Tracker | How it connects |
| --- | --- |
| GitHub | With the computer's GitHub sign-in from **Source control** |
| Linear | With a personal API key |
| Jira | With your site's address, your email, and an API token. Only Jira Cloud works. |

1. Choose **Set up** on the tracker's card, and follow the steps.
2. To use more accounts of Linear or Jira, choose **Add account**.

More is in [Issue trackers](/docs/git/issue-trackers).

**Disconnect** removes an account from Parallax. It doesn't revoke the key at the tracker.

Each computer has its own accounts. The keys are kept in its keychain, so Linear and Jira can't be connected on a Windows computer.
