---
title: Issue trackers
description: Connect GitHub, Linear, and Jira so your assigned issues show up in Parallax.
sources: [daemon/src/issues.rs, daemon/src/issues/github.rs, daemon/src/issues/linear.rs, daemon/src/issues/jira.rs, daemon/src/secrets.rs, apps/desktop/src/renderer/settings/IssueTrackerSettings.tsx, apps/desktop/src/renderer/settings/TrackerSetupDialog.tsx]
---

Parallax can read the issues assigned to you on GitHub, Linear, and Jira Cloud. You see them on the [Issues page](/docs/git/issues), and can start a thread from any of them.

Each computer keeps its own accounts. An issue that two of your computers can read shows up once.

## Connect a tracker

Open **Settings > Issue trackers**. If you have more than one computer, pick one first.

| Tracker | How it connects | Works on |
| --- | --- | --- |
| GitHub | The computer's GitHub CLI sign-in | macOS, Linux, Windows |
| Linear | A personal API key | macOS, Linux |
| Jira Cloud | Your email and an API token | macOS, Linux |

You can connect several Linear workspaces and Jira sites with **Add account**. GitHub has one account for each computer.

### GitHub

If the [GitHub CLI](/docs/git/github) is signed in on that computer, GitHub is connected already. Choose **Manage** or **Set up** to go to **Settings > Source control**.

### Linear

1. Choose **Set up** next to Linear.
2. In Linear, open **Settings > Security & access** and create a personal API key.
3. Paste it into **API key** and choose **Connect**.

### Jira

1. Choose **Set up** next to Jira.
2. In **Site**, enter your Jira address, such as `acme.atlassian.net`.
3. Create an API token in your Atlassian account.
4. Enter the **Email** that you sign in to Atlassian with, and the **API token**.
5. Choose **Connect**.

Only Jira Cloud works. Jira Data Center and Jira Server don't.

## Where keys are kept

Parallax checks the key with the tracker, then puts it in the computer's keychain: Keychain on macOS, and the Secret Service, such as GNOME Keyring or KWallet, on Linux. It isn't written to a file, and it isn't shown again.

Parallax doesn't keep secrets on Windows yet, so Linear and Jira can't be connected on a Windows computer. If you also have a Mac or a Linux computer, connect them there. The app on Windows then shows those issues too.

The key gives Parallax the same access as your account. Parallax doesn't give the key to agents.

## Disconnect

Choose **Disconnect** beside the account. This deletes the key from the keychain. To be sure nobody can use it, delete it in Linear or Atlassian too.

GitHub is disconnected by signing out of the GitHub CLI, with `gh auth logout` in a terminal on that computer.

## Problems

- **It says the key is refused.** The key was deleted, has expired, or belongs to another site. Create a new one and connect again. An account you've connected before gets the new key.
- **A tracker shows an error above the list.** The others still work. The message comes from the tracker.
- **The computer needs an update.** Its version of Parallax can't read issues. See [Updates](/docs/computers/updates).
