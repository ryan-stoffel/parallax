---
title: Schedules and Secrets
description: The settings pages for scheduled prompts and for secrets that agents can use.
sources: [apps/desktop/src/renderer/settings/ScheduleSettings.tsx, apps/desktop/src/renderer/settings/SecretSettings.tsx, daemon/src/keystore.rs]
---

## Schedules

**Settings > Schedules** lists prompts that run on a timer or a webhook, on every connected computer. You make one by asking an agent. This page lets you:

- turn one off and on with its switch
- start it at once with **Run now**
- delete it

Each line shows when it runs next and how the last run went. More is in [Schedules](/docs/automation/schedules) and [Webhooks](/docs/automation/webhooks).

## Secrets

**Settings > Secrets** keeps passwords, API keys, and `.env` files that agents need. An agent asks for a secret by its name.

> [!WARNING]
> Every agent on the computer can use a saved secret without asking you, until it expires or you delete it.

### Add a secret

1. Pick the computer, and choose **Add secret**.
2. Give it a **Name** that says what it is. Agents ask for it by that name.
3. Paste the **Value**. A whole `.env` file works, with its line breaks.
4. Under **Expires**, choose **Never**, which is the default, **In 1 day**, **In 7 days**, **In 30 days**, **In 90 days**, or **On a date**.
5. Choose **Save secret**.

**Replace** sets a new value. Saving under a name that exists replaces that secret too.

### Where secrets are kept

A secret is kept in the keychain of the computer you picked. On Linux that needs an unlocked Secret Service, such as GNOME Keyring. A Windows computer can't save secrets yet. How agents use secrets is in [Secrets](/docs/agent-tools/secrets).

When an agent's commands use a secret, `plxd` also writes it to a private file in the data folder, which it deletes after 24 hours. Until then that agent can read it, and the file stays if you delete the secret here.

A thread can also ask you for a secret while it works. You can answer that once without saving it.
