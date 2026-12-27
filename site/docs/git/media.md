---
title: Screenshots and recordings
description: How agents add images and videos to a pull request, and where the files are stored.
sources: [daemon/src/pr_media.rs, daemon/src/mcp/triggers.rs]
---

An agent can add screenshots or short recordings to a pull request's description, for example to show a page before and after a change. GitHub has no way for programs to upload a picture into a description, so Parallax stores the files in your repository and links to them.

## Ask for it

```text
Open a pull request and add a screenshot of the new settings page.
```

The agent takes the picture with one of its [tools](/docs/agent-tools), uploads it, and puts the link in the description.

## Where the files go

Parallax commits each file to a branch of the repository named `pr-media`. It makes that branch from the default branch the first time. The branch is never merged, so the files don't get into your code. They do count toward the repository's size.

Links point to one exact commit, so they keep working when more files are added. If someone deletes the `pr-media` branch, the pictures in older pull requests can stop loading. Don't delete it.

> [!WARNING]
> Anyone who can read the repository can see these files. In a public repository, that's everyone. Tell your agent not to upload pictures with private data.

## Limits

| | |
| --- | --- |
| Images | `png`, `jpg`, `jpeg`, `gif`, `webp` |
| Videos | `mp4`, `mov`, `webm` |
| Size | Up to 25 MB for each file |
| Videos in a description | They show as a link, not as a player |
| Private repositories | GitHub doesn't display the pictures, because the links carry no sign-in |

Your GitHub account must be allowed to push to the repository. The same file isn't uploaded twice: Parallax remembers the link and gives it out again. After the `pr-media` branch was deleted, that link can be broken. A picture that differs, such as a new screenshot, gets a new link.
