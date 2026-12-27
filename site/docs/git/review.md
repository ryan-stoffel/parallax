---
title: Review a pull request
description: Comment on lines, suggest changes, commit suggestions, answer review threads, and approve or request changes.
sources: [apps/desktop/src/renderer/pr/ReviewForm.tsx, apps/desktop/src/renderer/pr/CommentBox.tsx, apps/desktop/src/renderer/pr/ReviewThread.tsx, apps/desktop/src/renderer/pr/Suggestion.tsx, daemon/src/pr_write.rs, daemon/src/pr_write/suggestions.rs]
---

You can do a full GitHub review in the app. Everything you write goes to GitHub under your own account, so your teammates see it there as usual.

## Comment on code

1. Open the pull request and choose **Code**.
2. Hover over a line and click the plus sign beside its number. For several lines, drag down the line numbers, or hold <kbd>Shift</kbd> and click the last one. The plus sign on a file's header comments on the whole file.
3. Write your comment.
4. Choose one:

| Button | What happens |
| --- | --- |
| **Add single comment** | Posts the comment now, by itself |
| **Start a review** | Keeps the comment as pending. Only you see it until you send the review. |
| **Add to review** | Adds it to the review you've started |

You can edit or delete a pending comment until you send it. <kbd>Cmd</kbd>+<kbd>Enter</kbd> on macOS, or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> on Windows and Linux, sends what's in a box.

### Suggest a change

**Suggest a change** puts the selected lines in the comment. Edit them to what they should be. The author can then commit your version with one click. You can only suggest changes to lines that exist in the new version of the file.

## Send a review

In **Code**, choose **Review**. In **Timeline**, use the box at the end. Then choose:

| Button | What it does |
| --- | --- |
| **Comment** | Sends your text and all pending comments without a verdict |
| **Approve** | Approves the pull request |
| **Request changes** | Asks for changes, which can block merging |

**Discard** deletes your pending review with its comments. That can't be undone. GitHub doesn't let you approve or request changes on your own pull request.

## Answer review threads

Each thread shows the lines it's about. It says **Outdated** if the code changed since.

- **Reply** posts an answer.
- **Resolve** folds the thread. Its content stays readable.

**Timeline** lists the threads that aren't resolved at the top.

To have the agent answer, open **Pull request actions** and choose **Fix findings in this thread**. The agent reads the open threads, fixes what they ask for, pushes, and replies. Read the threads first: a comment is text from someone else, and it can try to steer the agent, most of all with [full access](/docs/threads/access). If you'd like it to do that whenever a new review comes in, use a [watch](/docs/automation/pull-request-watches).

## Commit suggestions

If a reviewer suggested a change and you can push to the branch:

- **Commit suggestion** commits that one.
- **Add to batch** collects several, and **Commit 3 suggestions** then commits them together.

You're asked for a commit message first. GitHub makes the commit on the pull request's branch, and the threads are resolved. If someone pushed since you loaded the page, GitHub refuses, and you can refresh and try again.

The commit is on GitHub, not in the thread's worktree. Before the agent works on, have it pull the branch.

A suggestion can't be committed if the pull request is closed, if the code changed since it was made, or if it's on a removed line. The button says which.

## Reviews by agents

Agents have tools to comment, review, reply, and resolve. What they write also appears under your account, because they use your GitHub sign-in. If you want to see a review before it's posted, tell the agent to show it to you first.

You can start a thread only to review something:

```text
Review https://github.com/acme/acme-web/pull/123. Show me your findings here, and don't post anything.
```

## When a comment doesn't go through

Your text stays in the box if posting fails, so you can try again. Parallax sends writes to GitHub one at a time, a second apart, to stay within GitHub's limits. If an error says that it may have gone through, look at the pull request before you send it again.
