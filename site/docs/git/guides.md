---
title: Pull request guides
description: A short written walk through a pull request, with the changes in the order to read them.
sources: [daemon/src/pr_guide.rs, apps/desktop/src/renderer/pr/Guide.tsx, apps/desktop/src/renderer/PullRequests.tsx]
---

A guide explains a pull request before you read its diff. It starts with an overview, then goes through the changes in steps, in the order that makes them easiest to follow. Use it for a big pull request, or for code that you don't know.

## Read a guide

1. Open the pull request and choose **Guide**.
2. Read the **Overview**.
3. Go through the steps with **Next step** and **Previous step**, or with <kbd>Left</kbd> and <kbd>Right</kbd>.
4. Click a change in a step to see those lines in **Code**.

A step may have a diagram if it explains the change better than words.

## How it's written

Parallax starts writing when you open a pull request that has no guide for its latest commit, on any of its tabs. The app says it's usually ready in a minute or two, and it stops after ten minutes. If it fails, Parallax doesn't try again for that commit until you ask for it.

| Detail | |
| --- | --- |
| What the model reads | The title, the description, and the diff. It can't run commands or open other files. |
| Which model | Your default model for new threads, if it's from Claude Code or Codex. Otherwise the model that names your threads. |
| Whose usage | Yours. Each guide uses some of your plan or API credit. |
| Where it's kept | On the computer that runs the thread. It isn't posted to GitHub. |

There's no setting to turn guides off, so each pull request you open can use some of your plan.

## Out of date guides

When someone pushes, the guide is marked **Out of date** and a new one is written. Until then you can read the old one. **Regenerate** writes a new one for the same commit. Parallax keeps only the newest guide of each pull request.

## Limits

- The model reads up to about 150 KB of the diff, and up to 20 KB of one file. Files that didn't fit are named in the guide.
- A guide has at most 20 steps.
- It needs Claude Code or Codex on the thread's computer.
- A model can misunderstand code. Use the guide to find your way, and judge the change by the diff.
