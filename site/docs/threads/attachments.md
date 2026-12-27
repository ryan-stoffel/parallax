---
title: Attachments and context
description: Send images and files to an agent, and attach another thread's conversation.
sources: [apps/desktop/src/renderer/images.ts, apps/desktop/src/renderer/attachments.ts, apps/desktop/src/renderer/uploads.ts, apps/desktop/src/renderer/Composer.tsx, daemon/src/images.rs, daemon/src/methods/host.rs, daemon/src/agents/attached.rs, apps/desktop/src/renderer/DocumentView.tsx]
---

An agent can read everything in the thread's folder. Attach something when it needs a file or a conversation from somewhere else.

## Attach files and images

- Choose **Attach files** under the message box.
- Drag files onto the message box.
- Paste an image or a copied file.

| | Images | Other files |
| --- | --- | --- |
| Types | PNG, JPEG, GIF, and WebP | Any |
| How many | 10 in a message | No set limit |
| Size | Scaled down when the longer side is over 2,000 pixels | Up to 1 GiB each |
| How the agent gets them | As images, and as files | As file paths it can open |

A pasted image also shows in your text as `[Image 1]`, so you can write about a certain one. Select a thumbnail to see the image larger. The X removes it.

Files are copied to the thread's computer, into the `uploads` folder of its data folder (`~/.parallax/uploads`). They aren't added to your repository. Your message ends with a list of their paths, which the transcript shows as cards. If the connection drops during an upload, the upload continues when it's back.

> [!NOTE]
> Parallax doesn't delete uploaded files, not even when you delete the thread. To free the space or remove something private, delete files in that `uploads` folder yourself. Cards in old messages can't open a file that's gone.

## Attach a thread

An agent can read another thread's conversation as context.

1. Type `@` and part of the thread's title, or words that were said in it.
2. Pick the thread under **Threads**.

You can also drag a thread from the sidebar onto the message box.

The agent gets a text summary of up to 32 KiB of that conversation, as it stands when you send. It leaves out the steps the agent took. When the conversation is longer, the first message and the newest turns are kept. If you attach the same thread again later, only what's new goes along.

A thread on another of your computers is passed as a reference. The agent reads it when it needs to, so attaching a long one uses no context until then.

## Name a file

Type `@` and part of a file's name to put its path in your message. The menu shows at most 50 files, so keep typing if yours isn't there.

## Files the agent sends you

An agent can present a file it made or changed. The transcript shows it as a card. Choose the card to open the file in the [side panel](/docs/threads/side-panel).

| Type | How it opens |
| --- | --- |
| PDF, Word, and PowerPoint | As pages |
| Excel | As sheets, up to 1,000 rows and 60 columns of each |
| Images and videos | As they are |
| Markdown and HTML | Rendered under **Preview**, or as text under **Source** |
| Anything else | Its size, with a button to download it |

You can view these files but not edit them there. To edit a file in the thread's folder, use the [Files view](/docs/threads/files).

## Problems

- **That image is too large to send.** The image is still too big after scaling. Crop it or attach a smaller one.
- **Only PNG, JPEG, GIF, and WebP images can be sent.** Convert the image first. Screenshots are PNG on most systems.
- **This host's plxd can't take images.** That computer runs an older version. Update it.
