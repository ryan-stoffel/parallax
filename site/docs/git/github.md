---
title: Connect GitHub
description: Install the GitHub CLI, sign in on each computer, and choose how pull requests open and merge.
sources: [daemon/src/github.rs, daemon/src/gh_shim.rs, apps/desktop/src/renderer/settings/SourceControlSettings.tsx, apps/desktop/src/renderer/prefs.ts]
---

Parallax uses the GitHub CLI, a program called `gh`, for pull requests and GitHub issues. It runs on the computer where your threads run and uses your own GitHub account. You don't need it for worktrees, commits, or diffs.

## Set it up

1. Open **Settings > Source control**. If you have more than one computer, pick it at the top.
2. Under **Hosting**, choose **Install** if `gh` isn't there yet. If you installed it yourself, Parallax uses yours.
3. Choose **Sign in**. A code appears.
4. Choose **Copy**, then **Open GitHub**, and enter the code on GitHub's page.
5. Approve the request there. The app shows **Signed in to GitHub**.

GitHub's page opens on the computer in front of you, even when you're signing in for another computer. The code is good for 15 minutes at most. **Cancel** stops the sign-in.

You can also run `gh auth login` in a terminal on that computer. Choose **Refresh** afterwards.

### What the setup does

| Step | Details |
| --- | --- |
| **Install** | Downloads the latest release of the GitHub CLI from its own GitHub repository, checks it against the release's SHA-256 list, and puts it in Parallax's data folder under `tools/gh`. Nothing else on the computer changes. A `gh` that you install later is used instead. |
| **Sign in** | Runs `gh auth login --web`, then `gh auth setup-git`, so `git push` over HTTPS works with the same sign-in. |

The GitHub CLI keeps your token. Parallax never reads it.

## Pull request settings

These are under **Pull requests** on the same page. They belong to this copy of the app, not to a computer that runs your threads.

| Setting | Default | What it does |
| --- | --- | --- |
| **Open pull requests in** | **System browser** | Where buttons that open GitHub take you. **Side panel browser** keeps you in the app. |
| **Click a pull request link to** | **Open in Parallax** | What a click on a link to the thread's own pull request does. Hold <kbd>Cmd</kbd> on macOS or <kbd>Ctrl</kbd> on Windows and Linux while you click to do the other. |
| **Merge method** | The first one the repository allows | Which method the merge button starts with. A repository that doesn't allow your choice uses its own first one. |
| **Delete branch on merge** | On | Whether **Delete branch after merging** starts checked. |

## How agents use GitHub

Agents work with your GitHub sign-in too. Parallax gives them [tools](/docs/agent-tools/mcp-reference#pull-requests) to read, comment on, and merge pull requests.

GitHub limits how many requests your account can make in an hour, and all your threads share that limit. To save it, Parallax puts a small filter in front of the `gh` that agents run:

- It refuses a few commands that a Parallax tool replaces, such as `gh pr checks`, `gh run watch`, and `gh pr diff` with a number or a link, and tells the agent which tool to use.
- It refuses reads when fewer than 200 requests are left, until GitHub resets the limit.

Your own terminals don't have this filter.

## Problems

| What you see | What to do |
| --- | --- |
| **Set up GitHub** on a failed action | `gh` is missing or signed out on the computer that runs the thread. The button opens **Settings > Source control** there. |
| **GitHub sign-in didn't finish** | The code ran out, or the request was turned down. Choose **Sign in** again. |
| A push is refused, but pull requests can be read | Your `origin` uses SSH and the computer has no working key for it, or your account can't write to the repository. Try `git push` in a terminal there to see git's full message. |
