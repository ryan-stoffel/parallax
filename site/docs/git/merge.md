---
title: Merge a pull request
description: Merge methods, auto-merge, merge queues, and what the reasons for a blocked merge mean.
sources: [apps/desktop/src/renderer/pr/MergeBox.tsx, apps/desktop/src/renderer/pr/model.ts, daemon/src/pr_write.rs, daemon/src/pr_watch.rs, daemon/src/agents/cleanup.rs]
---

The status box at the top of a pull request's **Summary** shows its checks, its reviews, and whether it conflicts with the branch it goes into. The merge button is below them.

## Merge now

1. Open the pull request and choose **Summary**.
2. Check the method on the button. The arrow beside it lists the methods that the repository allows.
3. Look at the commit message under the button. It shows what will be in the history.
4. Click the button.

| Method | Result |
| --- | --- |
| **Squash and merge** | All commits become one |
| **Create a merge commit** | All commits are kept, joined by a merge commit |
| **Rebase and merge** | The commits are replayed one by one, without a merge commit |

**Delete branch after merging**, in the same menu, deletes the branch on GitHub when you merge right away. It starts checked. You can change that and the method it starts with in [Settings > Source control](/docs/git/github#pull-request-settings).

Parallax merges only the commit that you're looking at. If someone pushed in the meantime, GitHub refuses, and you can refresh and look again.

The app doesn't ask again before it merges.

## Merge later

While checks or reviews are missing, **Merge when ready** turns on GitHub's own auto-merge. GitHub then merges as soon as its rules are met, even if Parallax isn't running. The repository must allow auto-merge in its settings on GitHub. The box says **Auto-merge is on**, and **Turn off** cancels it.

**Merge when ready** doesn't delete the branch, even with **Delete branch after merging** checked. Delete it on GitHub, or turn on automatic deletion in the repository's settings there.

An agent has another way: Parallax itself waits for the checks and reviews, and then merges. It works in repositories without auto-merge too. See [Merge when it's ready](/docs/automation/pull-request-watches#merge-when-its-ready).

## Why it can't merge

| What you see | What to do |
| --- | --- |
| **This pull request is a draft** | Choose **Ready for review** |
| **This branch has conflicts** | Ask the agent to merge or rebase the base branch and solve the conflicts |
| "This branch is behind main" | Choose **Update branch**, which merges the base branch in on GitHub |
| **Waiting for checks** | Wait, or choose **Merge when ready** |
| **Checks failed** | Look at [the check](/docs/git/checks) |
| **Merging is blocked** | A rule on GitHub isn't met, usually a required review |
| **Checking whether it can merge** | GitHub is still working it out. This takes a few seconds after a push or another merge. |

**Some checks didn't pass** and **Can merge** aren't blocks. GitHub allows the merge, but something isn't as it should be, such as a failed check that isn't required.

After **Update branch**, the new commit is on GitHub and not in the thread's worktree. Have the agent pull before it goes on.

## Merge queues

Some repositories use a GitHub merge queue, which tests and merges pull requests in order. When an agent asks Parallax to merge into such a branch, Parallax adds the pull request to the queue and follows it until GitHub has merged it.

The status box doesn't show a queue or your place in it. Follow it on GitHub.

## After the merge

- The box shows who merged it and when. **Delete branch** removes the branch on GitHub. The app doesn't know whether the branch still exists, so the button can also show after it's gone.
- Parallax archives the thread and removes its worktree and local branch, if nothing in them would be lost. See [After a merge](/docs/git/worktrees#after-a-merge).
- Your own checkout doesn't change. Pull to get the merged work.
