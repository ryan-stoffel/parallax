---
title: Storage
description: See how much disk space Parallax uses, clear the cache, and delete archived threads.
sources: [apps/desktop/src/renderer/settings/StorageSettings.tsx, apps/desktop/src/main/storage.ts]
---

Open **Settings > Storage**.

## On this computer

| Item | What it is | What you can do |
| --- | --- | --- |
| **Threads and history** | The database with your threads | Open its folder |
| **Worktrees** | The folders threads work in | Open the folder. To delete old ones, use [Worktrees](/docs/settings/worktrees#cleanup). |
| **Logs** | What `plxd` writes down about its own work | Open the folder |
| **App data** | The app's settings, and the browser's sign-ins and history | Open the folder |
| **Cache** | Web pages and code that load faster the next time | **Clear** it. You lose nothing you made. |

> [!WARNING]
> Don't delete files in these folders by hand while Parallax runs. The database and the worktrees belong together.

The sizes are for this computer. Other computers aren't counted.

## Archived threads

This lists how many archived threads each computer has. **Delete all** deletes them, with their transcripts and worktrees, after you confirm. To delete a single thread, use its menu in [the sidebar](/docs/threads/sidebar).
