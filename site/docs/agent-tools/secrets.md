---
title: Secrets
description: How agents ask for passwords, keys, and .env files without the chat, and how they use the ones you saved.
sources: [daemon/src/secrets.rs, daemon/src/mcp/delegation.rs, daemon/src/keystore.rs, apps/desktop/src/renderer/Secret.tsx, apps/desktop/src/renderer/settings/SecretSettings.tsx]
---

Don't paste a password or an API key into a message. It would stay in the conversation and go to the model. Let the agent ask for it on a card instead, or save it once for all threads.

This works on macOS and Linux. On a Windows computer Parallax has no place to keep secrets, and agents there can't ask for them. On Linux it needs a running Secret Service, such as GNOME Keyring.

## Answer a card

An agent asks when it needs a secret, for example after a command fails because you're not signed in. You can also offer it:

```text
Deploy to staging. I'll give you the API key.
```

1. A card appears over the message box. It says what the agent needs and why.
2. Fill it in. The agent picks which kind of card you see:

   | Card | For |
   | --- | --- |
   | One hidden field | A password, a token, or an API key |
   | A small editor | A whole `.env` file. **Show values** makes the values visible |
   | A file picker | A file you already have, such as a private key |

3. Choose **Save**, or **Decline** if you don't want to give it. The agent is told that you declined.

The agent waits 10 minutes unless it asks for more, and an hour at most. If the turn ends first, the card closes.

## What the agent gets

The card says which of these it is.

| | A one-time reference | A private file |
| --- | --- | --- |
| For | A tool of Parallax, such as the signing secret of a [webhook](/docs/automation/webhooks) | The agent's own commands, such as `curl` or `ssh` |
| Does Parallax give the agent the value | No, only the reference | Yes, in the file. It's in the conversation if a command prints it |
| Works | Once, in this thread, within 24 hours | In this thread, for 24 hours. Then the file is deleted |
| Where the value is | The computer's keychain | A file that only your user can read |

A `.env` file or a picked file is always handed over as a private file.

> [!WARNING]
> With a private file, the agent is told to use the value only inside a command and never to print it. Nothing enforces that. A command that prints the value puts it in the conversation. Use keys that you can replace, with as few rights as the task needs.

An agent may also copy the value to where the task needs it, such as a `.env` file in the project. That copy isn't deleted after 24 hours.

## Save a secret for all threads

For a value that agents need often, open **Settings > Secrets** and choose **Add secret**.

| Field | Meaning |
| --- | --- |
| **Name** | What agents ask for. Name it for what it is, such as "Staging API key". Up to 100 bytes |
| **Value** | A password, a key, or a whole `.env` file, up to 64 KB |
| **Expires** | **Never**, after 1, 7, 30, or 90 days, or **On a date** |

Every agent on that computer can use a saved secret without asking you. It sees the names, asks for one by name, and gets the value as a private file for 24 hours. A line in the conversation says "Used a saved secret".

To change a value, choose **Replace**. To remove it, choose **Delete**. The value is never shown again. Files that agents already got stay until their 24 hours are over.

Agents learn the names when their program starts. If a running agent doesn't know a new secret, tell it the name.

> [!NOTE]
> If you save a sudo password, every agent on that computer can run commands as an administrator without asking you for the password. The thread's access level still decides whether it asks before it runs a command.

Where all of Parallax's credentials are kept is in [Secrets and credentials](/docs/security/secrets).
