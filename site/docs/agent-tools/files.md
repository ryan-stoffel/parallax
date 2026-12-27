---
title: Files an agent shows you
description: How agents hand over documents, images, videos, and other files, and where the files are.
sources: [daemon/src/mcp/files.rs, apps/desktop/src/renderer/FileCards.tsx]
---

When an agent makes something for you, such as a PDF, a spreadsheet, or a screenshot, it can present the file. The file then shows in the conversation, and you can open or download it there, also when the thread runs on another computer.

For all the files in the thread's folder, use the [Files view](/docs/threads/files).

## Ask for it

```text
Turn the results into a spreadsheet with one sheet per region.
```

```text
Write the proposal as a Word document.
```

Agents are told to build documents with Python libraries, and to install the ones that are missing. On a computer without Python that doesn't work.

## How each kind shows

| File | In the conversation | When you select it |
| --- | --- | --- |
| `.docx`, `.xlsx`, `.pptx`, `.pdf` | A card with its first pages | Opens in the side panel |
| `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` | The picture, as wide as the conversation | Opens larger |
| `.mp4`, `.webm`, `.mov` | A player | Plays |
| `.md`, `.html` | A card with its name and size | Opens in the side panel as a page. **Source** shows its text |
| Anything else, such as `.zip` or `.csv` | A card with its name and size | Opens a note in the side panel with a download button |

Every file has a **Download** button in the conversation too.

The side panel shows documents for reading only. To change one, ask the agent, or download it and use your own app.

## Where the files are

A presented file is in the thread's folder. In a worktree, that means it's among the thread's changes, and a commit can include it. Tell the agent if you don't want that.

If the agent made a document, picture, or video somewhere else, such as in `/tmp`, Parallax copies it into the thread's folder first and replaces a file of the same name there. Files of other kinds have to be in the folder already, so an agent can't pull a key file in by mistake.

The card reads the file from the folder. If the file is deleted or its worktree is removed, the card can't open it anymore. Files presented by a thread that works for an orchestrator are also copied to the orchestrator's `artifacts` folder, so they stay when the worktree goes.

## Permission

Presenting a file doesn't ask you. Writing the file does what the thread's [access level](/docs/threads/access) says.

## Limits

Ten files at a time, each up to 256 MiB.
