---
title: Hubs
description: Run Claude Code and Codex through a CLIProxyAPI hub that holds your accounts.
sources: [daemon/src/providers/hubs.rs, apps/desktop/src/renderer/settings/HubSettings.tsx, apps/desktop/src/renderer/hubs.ts]
---

A hub is a server you run yourself that holds several Claude and ChatGPT accounts and spreads requests over them. Parallax works with one kind, [CLIProxyAPI](https://help.router-for.me/). Use a hub if you have many accounts, or if you want to sign in once and use the accounts on all your computers.

Parallax doesn't install or run the hub. Set it up first, on a computer that your other computers can reach.

## Add a hub

1. Open **Settings > Providers** and find **Hubs**.
2. Choose **Add hub**.
3. Fill in:

| Field | Meaning |
| --- | --- |
| **Name** | What menus call it. "Home hub" is filled in. |
| **URL** | The hub's address |
| **Access key** | One of the keys in the hub's `api-keys` setting |
| **Management key** | Optional. Lets Parallax show and change the hub's accounts. |
| **Computers** | Which connected computers get the hub |

4. Choose **Add hub**.

The keys are kept in each computer's keychain, so a Windows computer can't use a hub.

> [!WARNING]
> Anyone with the access key can use your accounts, and the management key can add and remove them. If the hub's address starts with `http://`, both keys and your conversations travel unencrypted. Use that only on the same computer or a network you trust. Parallax advises running a hub at home, not on a rented server, and using Claude subscriptions only through Claude Code.

## Use it

A hub adds a Claude Code and a Codex provider to each computer. The model menu shows them as another account, with the models the hub offers. You need the `claude` and `codex` programs and `curl` on the computer, but no sign-in there.

Your own Claude Code and Codex settings still apply.

## Manage accounts

With a management key, choose **Manage** to see each account with its plan and limits.

- **Add account** signs one in. Pick Claude or Codex, and sign in in your browser. If the page doesn't load at the end, copy its address and paste it into Parallax.
- The switch turns an account off or on at the hub.
- Removing an account deletes its sign-in from the hub, for every computer. To use it again, sign it in again.

## Problems

- **Not connected.** The computer can't reach the address, or the access key is wrong. Open the address in a browser on that computer.
- No accounts are listed. Add the management key, and check that the hub has remote management turned on.
