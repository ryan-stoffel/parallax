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
> Don't delete the database or worktrees by hand. They belong together, and worktrees can hold changes that exist nowhere else. `plxd` also goes on using them after you quit the app.

The sizes are for this computer. Other computers aren't counted.

## Archived threads

This lists how many archived threads each computer has. **Delete all** deletes them after you confirm. To delete a single thread, use its menu in [the sidebar](/docs/threads/sidebar).

> [!WARNING]
> **Delete all** can't be undone. What goes with the threads depends on **Delete worktrees with deleted threads** in [Worktrees](/docs/settings/worktrees#cleanup) on that computer:
>
> - On, which is the default: their transcripts, worktrees, and branches, with changes that aren't committed or pushed, and the files of threads without a repository.
> - Off: their transcripts. Worktrees, branches, and the files of threads without a repository stay on disk. To get rid of private files, delete them yourself in `worktrees/` and `scratch/` in the [data folder](/docs/start#where-parallax-keeps-things), but only those of threads you have deleted.

## Files you attached

Files you attach to messages stay in `uploads` in the [data folder](/docs/start#where-parallax-keeps-things), also after you delete the thread. This page doesn't list them. To clear them, delete files in that folder yourself. See [Attach files and images](/docs/threads/attachments#attach-files-and-images).
