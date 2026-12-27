---
title: Pull requests page
description: Every pull request that your threads work on, across repositories and computers, in one list.
sources: [apps/desktop/src/renderer/PullRequestsPage.tsx, apps/desktop/src/renderer/pullRequestSearch.ts]
---

The **Pull requests** page lists every pull request that's linked to one of your threads, from all connected computers. Use it to see what waits for a review or a merge. Pull requests that no thread has linked aren't on it.

Open it with **Pull requests** in your profile menu at the bottom of the sidebar. In the **Traditional** sidebar, it's near the top, under **More** until you choose to show it. You can also press <kbd>Cmd</kbd>+<kbd>K</kbd> on macOS or <kbd>Ctrl</kbd>+<kbd>K</kbd> on Windows and Linux and type its name.

## Find a pull request

Type in the search box. Each word must appear in the title, number, repository, author, branches, labels, or thread title. Three words with a colon narrow it further:

| Search | Finds |
| --- | --- |
| `label:bug` | Pull requests with a label that contains "bug" |
| `author:sam` | Pull requests by an author whose name contains "sam" |
| `state:open` | One state: `open`, `draft`, `merged`, or `closed` |

**Filters** does the same with a click, by **State** (**Open**, **Draft**, **Merged**, **Closed**) and by **Checks** (**Passing**, **Failing**, **Pending**). A draft counts as **Draft**, not as **Open**.

**Sort** orders the list by **Recently updated**, **Newest**, **Oldest**, **Number**, or **Title**.

## Open one

Click a row, or move between rows with <kbd>J</kbd> and <kbd>K</kbd> and press <kbd>Enter</kbd>. The full [pull request view](/docs/git/pull-requests#read-a-pull-request) opens on the page, with room for the file tree and the side by side diff.

- The thread's name at the top opens the thread.
- <kbd>Esc</kbd> or **Pull requests** goes back to the list, with your search still there.
- The arrow on a row opens GitHub.

The list is read when you open the page. **Refresh** reads it again. Until a pull request has been read, search finds it only by its number, its address, or its thread's title.
