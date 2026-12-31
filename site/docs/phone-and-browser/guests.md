---
title: Guest links
description: Share one thread with someone for 24 hours, without giving them an account or access to your computer.
sources: [apps/desktop/src/renderer/ShareWithGuest.tsx, apps/desktop/src/renderer/GuestSuggestions.tsx, apps/desktop/src/renderer/hosted/GuestPage.tsx, apps/desktop/src/renderer/guestLinks.ts, daemon/src/server/remote/guest.rs, daemon/src/server/remote/guest/files.rs, relay/src/host.ts]
---

A guest link shows one thread, live, to one person in one browser. It's read-only and ends after 24 hours. The guest doesn't need a Parallax account.

## Share a thread

The thread's computer needs [Parallax Connect](/docs/computers/connect) and **Parallax on the web** turned on.

1. Open the thread's menu and choose **Share with guest…**.
2. Choose whether the **Guest can suggest messages**. It's on by default.
3. Choose **Create link**, then **Copy link**.
4. Send the link to one person.

> [!WARNING]
> The guest sees the whole thread, including everything the agent read or printed, such as file contents and command output. Read it through before you share it.

Copy the link before you close the window. Parallax doesn't keep it. If you lose it, stop sharing and create another.

The phone app has **Share with guest** in a thread's menu too. A read-only device can't make links.

## What the guest sees

The page opens only when the guest chooses **Open**, and then works only in that browser. Anyone else who has the link is refused.

| The guest sees | The guest doesn't see |
| --- | --- |
| The thread's title, status and when it was made | Any other thread, project or computer |
| Your messages and the agent's replies | Files, diffs, terminals and settings |
| The agent's tool calls and their output | Images in messages |
| New messages as they come | Your account or your devices |

Files and diffs aren't open to the guest, but a tool call's output can contain parts of them. A file you attached to a message shows by its name.

## Suggested messages

Unless you turned it off, the guest can write messages for you to consider. Each waits at the end of the thread until you send or dismiss it. One you send runs as your own message. Up to 5 can wait at once.

The thread shows **Needs you**, and your computers and [phone](/docs/phone-and-browser/notifications) notify you. The notification names the thread and never says what the guest wrote. The guest's page says whether a message is waiting, was sent or was dismissed.

### Files with a message

A message can carry up to 4 files, 10 MB together. They can be images, PDFs or plain text files. The images can be 50 megapixels together. Choose a file to look at it before you send the message. An agent can read more in a PDF than its pages show, such as white text.

Until you choose **Send**, the files are only in the memory of your computer's `plxd`, and no agent can read them. **Send** saves them on the computer, as if you had attached them. **Dismiss** and the end of the link delete them.

> [!WARNING]
> A suggestion and its files come from someone else. Read them as carefully as you'd read a command you were asked to run.

## Stop sharing

Open the same window and choose **Stop sharing**. The guest is cut off at once. The window also shows when the link expires, and whether and when it was opened. If it was opened before you sent it, stop sharing and make a new one.

A link also ends when:

- 24 hours pass.
- You create a new link for the same thread.
- You archive or delete the thread.
- You turn off **Parallax on the web** on that computer.
- `plxd` restarts there.

## Messages a guest may see

| Message | What it means |
| --- | --- |
| This isn't a whole guest link | Part of the link is missing. Send it again |
| This link is open in another browser. A guest link works only in the first browser that opens it. | Someone, or another browser of the guest's, opened it first |
| This link has expired. Guest links last 24 hours. Ask for a new one. | Make a new link |
| The computer sharing this thread is offline or asleep. | Wake your computer |
| This link used its traffic for today. It works again after midnight UTC. | It reached its [daily limit](/docs/computers/limits#guest-links) |

## What you trust

The link opens at `app.parallax.codes`. As with [Parallax on the web](/docs/phone-and-browser/web#before-you-turn-it-on), whoever can publish that site could read what the guest reads.
