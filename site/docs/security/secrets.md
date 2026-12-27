---
title: Secrets and credentials
description: How to give an agent a password safely, and where Parallax keeps keys, tokens and sign-ins.
sources: [daemon/src/secrets.rs, daemon/src/keystore.rs, daemon/src/mcp/delegation.rs, daemon/src/remote.rs, daemon/src/relay/seal.rs, apps/desktop/src/renderer/settings/SecretSettings.tsx, apps/desktop/src/main/account.ts, site/public/privacy.html]
---

Don't put a password in a message. It becomes part of the thread's history and goes to the AI provider. Use one of the two ways below.

Both work on macOS and Linux. On Linux they need a running, unlocked Secret Service, such as GNOME Keyring. On Windows, Parallax can't store secrets, and refuses both.

## When an agent asks

An agent that needs a password, a token or a `.env` file can ask for it. A card appears in the thread. Type or paste the value, or on the desktop choose a file.

What you enter doesn't go into the chat. The card says what the agent gets:

| What the card says | What it means |
| --- | --- |
| Kept in this computer's keychain. The agent gets a one-time reference, never the value. | A Parallax tool uses the value once, for example to protect a webhook. The agent never sees it |
| Kept out of chat, in a private file this agent's commands can read for 24 hours. | The agent's own commands read the file. It's deleted after 24 hours |

> [!WARNING]
> In the second case the agent can read the value. It's told never to print it, but nothing enforces that. Give a secret that you can change later, with no more rights than the task needs.

A value can be up to 64 KB.

## Save a secret for every agent

Use this for a value that agents need again and again.

1. Open **Settings > Secrets** and choose the computer.
2. Choose **Add secret**.
3. Give it a name that says what it is, such as "sudo password". Agents ask for it by this name.
4. Enter the value, and choose when it expires: never, after 1, 7, 30 or 90 days, or on a date.
5. Choose **Save secret**.

Any agent on that computer can then use it without asking you. It gets the value in a private file for 24 hours. Parallax never shows the value again: **Replace** sets a new one, and **Delete** removes it.

Deleting a secret doesn't take back files already handed out. Each lasts its 24 hours.

An agent that was already running when you saved the secret may not know about it. Tell it the name.

## Where credentials are kept

| Credential | Where it's kept |
| --- | --- |
| API keys you add in **Settings**, and a provider's variables with **Secret** on | The computer's keychain: the login Keychain on macOS, the Secret Service on Linux. Not possible on Windows |
| A provider's variables with **Secret** off | As plain text in `providers.json` in [the data folder](/docs/computers/data-folder). Any program that runs as you can read it. On Windows this is the only way to save a provider's key in Parallax |
| Saved secrets, and tokens for issue trackers | The same keychain |
| A secret given as a file | `secrets/` in [the data folder](/docs/computers/data-folder), readable only by your user, for 24 hours |
| Your sign-in to Cursor | `auth.json` in the data folder, under `cursor-sdk/` in a folder for each provider you set up |
| Sign-ins to Claude Code, Codex and other command-line tools | Where the tool itself keeps them. Parallax runs the tool, which uses its own sign-in |
| GitHub | Where the GitHub CLI, `gh`, keeps it |
| Your Parallax sign-in | See [Accounts and devices](/docs/security/accounts#where-the-sign-in-is-kept) |
| The keys that identify this computer to your devices, and seal its notifications | Files in the data folder, readable only by your user on macOS and Linux |

API keys are handed to an agent's program when it starts. They don't appear in the list of running commands, in logs or in the thread.
