---
title: Pull requests
description: Open a pull request from a thread, link existing ones, and read them in the app.
sources: [apps/desktop/src/renderer/pr/PullRequestView.tsx, apps/desktop/src/renderer/PullRequests.tsx, apps/desktop/src/renderer/ThreadBar.tsx, daemon/src/worktree/pull_request.rs, daemon/src/agents/actor.rs, daemon/src/mcp/triggers.rs]
---

Parallax shows GitHub pull requests next to the thread that works on them. You can open one, read its diff, review it, follow its checks, and merge it without a browser. You need the [GitHub CLI](/docs/git/github) signed in on the computer that runs the thread.

## Open a pull request

Do one of these:

- Ask the agent to open it. It writes the title and description itself.
- Choose **Create PR** under the message box, or in **Thread details**.

**Create PR** pushes the thread's branch to `origin` and opens a pull request into the repository's default branch on GitHub. Its title is the thread's title, and its description is empty. If the branch already has an open pull request, Parallax pushes the new commits and shows that one instead.

The agent must have finished its turn, and the thread needs at least one commit. A thread in the **Local checkout** uses the branch that your checkout has out.

To open a draft or to choose another base branch, ask the agent.

## Linked pull requests

A thread can have several pull requests. They're linked to it when:

- you choose **Create PR**
- the agent opens one with `gh pr create`
- the agent links one with its tools, for example because you asked it to review a pull request

To link one that exists, tell the agent: "Link https://github.com/acme/acme-web/pull/123 to this thread." Only pull requests on github.com can be linked. To remove a link, ask the agent to unlink it.

Linked pull requests show in the sidebar, in the bar under the message box, in **Thread details**, and in the side panel under **Pull requests**. The color and icon show whether a pull request is open, a draft, merged, or closed.

## Read a pull request

Click a linked pull request to open it. The header shows its title and number, its author, its state, its size, and the branch it goes into. If it conflicts with that branch or is behind it, the branch name says so.

| Tab | What's there |
| --- | --- |
| **Summary** | Checks, reviews, and the merge button, then the description. The pencil edits the description. |
| **Guide** | A written walk through the changes. See [Guides](/docs/git/guides). |
| **Timeline** | Review threads that aren't resolved, then everything that happened, and a box to comment |
| **Code** | The diff with its review threads, the list of files, and the commits |

In a narrow side panel the header folds away while you scroll the diff. Make the panel wider for the file tree and the side by side view.

### Code

- Tick **Viewed** on a file when you've read it. GitHub stores this for your account, so it shows on github.com too. A file that changes later says **Changed since viewed**.
- Switch between **Unified** and **Split**, or fold all files, in the options above the diff.
- Hover over a line to [comment on it](/docs/git/review).
- A very large diff is cut, and the view tells you to open the rest on GitHub.

### Keeping up to date

An open pull request is read again every minute, and every 15 seconds while its checks run. The app also reads it when you come back to the window. **Refresh** reads it now.

## Actions

The menu with three dots, **Pull request actions**, has:

| Item | What it does |
| --- | --- |
| **Ask a question** | Puts the pull request in the thread's message box, for you to add your question |
| **Explain this PR** | Asks the thread's agent to walk you through the diff |
| **Fix findings in this thread** | Asks the agent to fix what reviews and failed checks found, push, and answer each review thread |
| **Ready for review**, **Convert to draft** | Changes the draft state |
| **Open on GitHub** | Opens the page |
| **Copy link**, **Copy PR number** | Copies it |
| **Close pull request** | Closes it without merging, after you confirm. You can reopen it on GitHub. |

<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> on macOS, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> on Windows and Linux, opens the thread's newest linked pull request on GitHub.

## Limits

The app reads up to 100 files, and the newest 100 commits, comments, reviews, and review threads of a pull request. Open bigger ones on GitHub to see all of it.

Labels, reviewers, assignees, and milestones can be changed on GitHub or by the agent, not in this view.
