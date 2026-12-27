---
title: Git and pull requests
description: How Parallax uses git, GitHub, and issue trackers, from a thread's first change to a merged pull request.
sources: [daemon/src/worktree/mod.rs, daemon/src/worktree/pull_request.rs, daemon/src/github.rs, daemon/src/issues.rs, apps/desktop/src/renderer/GitMenu.tsx, apps/desktop/src/renderer/pr/PullRequestView.tsx]
---

Threads in a repository work with git from the start. Each thread normally gets its own folder and branch, its changes are committed for you when it stops, and you can open, review, and merge the pull request without leaving the app.

## From task to merge

1. You start a thread in a repository. Parallax makes a [worktree](/docs/git/worktrees), which is a second folder of the same repository on a new branch. Your own checkout isn't touched.
2. A [setup script](/docs/git/setup-scripts) prepares the folder, if you have one.
3. The agent works. When it stops, Parallax [commits what changed](/docs/git/commit-and-push) on the thread's branch.
4. You or the agent [open a pull request](/docs/git/pull-requests) for the branch.
5. You read it, with a [guide](/docs/git/guides) if you like, and [comment, suggest, or approve](/docs/git/review).
6. [Checks](/docs/git/checks) run on GitHub. If one fails, you can send it back to the agent with one click.
7. You [merge](/docs/git/merge). Parallax archives the thread and cleans up its worktree and branch.

An agent can also look after a pull request by itself while you do something else. See [Pull request watches](/docs/automation/pull-request-watches).

> [!WARNING]
> Issues, review comments, and check logs can hold text by other people that tries to give an agent orders. Take care when you hand them to an agent with [full access](/docs/threads/access).

## What works with which service

| Service | What Parallax can do |
| --- | --- |
| Any git repository | Worktrees, commits, diffs, and pushing to a remote named `origin` |
| GitHub (github.com) | All of that, plus pull requests, checks, and issues |
| Linear | [Issues](/docs/git/issues) |
| Jira Cloud | [Issues](/docs/git/issues) |

Pull requests work only for repositories on github.com. Addresses on other servers, such as GitHub Enterprise Server, GitLab, or Bitbucket, aren't read as pull requests.

## Which computer does the work

Git and the GitHub CLI run on the computer that runs the thread, as your user, with the git name, email, and keys set up there. If you use several computers, [connect GitHub](/docs/git/github) on each one.

## In this section

| Page | What it covers |
| --- | --- |
| [Connect GitHub](/docs/git/github) | Installing the GitHub CLI, signing in, and pull request settings |
| [Worktrees and branches](/docs/git/worktrees) | Where threads work, how branches are named, and cleaning up |
| [Setup scripts](/docs/git/setup-scripts) | Commands that prepare new worktrees |
| [Repository actions](/docs/git/actions) | Buttons for the commands you run often |
| [Commit and push](/docs/git/commit-and-push) | Automatic commits, and the git buttons |
| [Pull requests](/docs/git/pull-requests) | Opening, linking, and reading them |
| [Review](/docs/git/review) | Comments, suggestions, and approvals |
| [Merge](/docs/git/merge) | Methods, auto-merge, merge queues, and why merging is blocked |
| [Checks and CI logs](/docs/git/checks) | Reruns, error lines, and fixes |
| [Guides](/docs/git/guides) | A written walk through a pull request |
| [Screenshots and recordings](/docs/git/media) | How agents put pictures in a pull request |
| [Pull requests page](/docs/git/pull-requests-page) | All pull requests of all threads in one list |
| [Issue trackers](/docs/git/issue-trackers) | Connecting GitHub, Linear, and Jira |
| [Issues](/docs/git/issues) | Your issues as a list or board, and starting threads from them |
