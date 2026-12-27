---
title: Issues
description: See the issues assigned to you as a list or a board, move and comment on them, file new ones, and start threads from them.
sources: [apps/desktop/src/renderer/IssuesPage.tsx, apps/desktop/src/renderer/IssueBoard.tsx, apps/desktop/src/renderer/IssueView.tsx, apps/desktop/src/renderer/NewIssueDialog.tsx, apps/desktop/src/renderer/issues.ts, daemon/src/issues.rs]
---

The **Issues** page shows the open issues that are assigned to you on GitHub, Linear, and Jira, together. Use it to pick what to work on next and hand it to an agent. [Connect a tracker](/docs/git/issue-trackers) first.

Open it with **Issues** in your profile menu at the bottom of the sidebar. In the **Traditional** sidebar, it's near the top, under **More** until you choose to show it. You can also press <kbd>Cmd</kbd>+<kbd>K</kbd> on macOS or <kbd>Ctrl</kbd>+<kbd>K</kbd> on Windows and Linux and type its name.

## List and board

Switch between **List** and **Board** at the top, or press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on macOS and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on Windows and Linux.

- **List** shows a row for each issue. Move with <kbd>J</kbd> and <kbd>K</kbd>.
- **Board** shows a card for each issue in four columns: **Backlog**, **To do**, **In progress**, and **Done**.

Both show the same issues, with the same search and filters:

| Control | What it does |
| --- | --- |
| **Search issues** | Each word must appear in the key, title, state, project, assignee, or tracker |
| Tracker buttons | Show only GitHub, Linear, or Jira |
| **Project** | Show only one repository, team, or project |
| **Sort** | **Recently updated**, **State**, or **Title** |
| **Clear** | Removes the filters |

## Move an issue

Drag its card to another column, or open the issue and pick a **State**. The change is made in the tracker right away.

Trackers have their own states, so a column may stand for several. A card you drop goes to the state with the column's name, or else to the first state of that kind. If the tracker has none, the card goes back and a message says so. GitHub has only open and closed issues, so its issues are always in **To do** and can only be moved to **Done**. In Jira, only the moves that your workflow allows work.

A card in **Done** stays there until you choose **Refresh**.

## Open an issue

Click it to read its description and comments. From there you can:

- change its **State**
- write a comment
- open it in its tracker
- choose **Start thread**

<kbd>Esc</kbd> goes back to the list.

## Start a thread from an issue

**Start thread** opens the New thread screen with the message already written: the issue's key and title, its address, and its description. Read it, pick a model, and send it.

> [!WARNING]
> Other people may have written the issue. Its text becomes part of your message, and it can contain orders to the agent. Read it before you send it, above all with full access. See [Permissions](/docs/threads/access).

- For a GitHub issue, Parallax picks the repository with the issue's name on that computer. If there isn't one, no repository is picked. Pick it yourself.
- For Linear and Jira, check that the repository is the right one.

Starting a thread doesn't move the issue or comment on it. If you want the agent to do that, say so and make sure it has a way to, such as the GitHub CLI or a tool of its provider. Parallax's own tools for agents don't include issue trackers.

## File an issue

1. Choose **New issue**.
2. Pick the tracker, then the repository, team, or project.
3. Write a **Title** and, if you like, a **Description** in Markdown.
4. Choose **Create issue**.

The issue is assigned to you. The dialog remembers the last place you filed one in.

## Limits

- Only open issues that are assigned to you are listed, up to 100 for each account, newest changes first.
- An issue shows its first 100 comments.
- Labels, priorities, due dates, and assignees can't be changed here.
- The page reads issues when you open it, when you choose **Refresh**, and after you change something. It doesn't update by itself.
