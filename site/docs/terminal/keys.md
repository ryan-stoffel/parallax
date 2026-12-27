---
title: Keys
description: Every key that parallax uses, in the prompt, in lists, in the sidebar and in settings.
sources: [daemon/src/tui.rs, daemon/src/tui/settings.rs]
---

The keys are fixed. They can't be changed.

## Prompt

| Key | What it does |
| --- | --- |
| <kbd>Enter</kbd> | Sends the message |
| <kbd>Alt Enter</kbd>, or `\` then <kbd>Enter</kbd> | Starts a new line |
| <kbd>Shift Tab</kbd> | Moves to the next mode |
| <kbd>Esc</kbd> | Stops the turn if one is running. Otherwise clears the prompt |
| <kbd>↑</kbd> <kbd>↓</kbd> | Goes through messages you sent since you started `parallax` |
| <kbd>←</kbd> with an empty prompt | Opens the sidebar |
| <kbd>Backspace</kbd> | Deletes the last character |
| `/` | Lists commands |
| `@` | Lists files |

The prompt only edits at its end: there's no moving within the text.

## Anywhere

| Key | What it does |
| --- | --- |
| <kbd>Ctrl C</kbd> | Clears the prompt. With an empty prompt, press it twice to quit |
| <kbd>Ctrl D</kbd> | Quits |
| <kbd>Ctrl O</kbd> | Opens or closes every group of tool calls |
| <kbd>Page Up</kbd> <kbd>Page Down</kbd>, or the mouse wheel | Scrolls |
| Click on tool calls | Opens or closes that group |
| <kbd>Shift</kbd> and drag | Selects text, in most terminals |

## Lists

These work in the lists for commands, files, providers, models, effort and mode.

| Key | What it does |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> | Moves |
| <kbd>Enter</kbd> | Picks |
| <kbd>Tab</kbd> | Completes a command or a file |
| <kbd>Esc</kbd> | Closes the list |

## Sidebar

| Key | What it does |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Page Up</kbd> <kbd>Page Down</kbd> | Moves |
| <kbd>Enter</kbd> or a click | Opens the thread, or starts one on a repository's row |
| <kbd>N</kbd> | Starts a thread in the selected repository |
| <kbd>Esc</kbd> <kbd>←</kbd> <kbd>→</kbd>, or a click outside | Closes it |

## Approvals

| Key | What it does |
| --- | --- |
| <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> | Gives that answer |
| <kbd>↑</kbd> <kbd>↓</kbd>, then <kbd>Enter</kbd> | Chooses and gives an answer |
| <kbd>Esc</kbd> | Answers No |

## Settings

| Key | What it does |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Page Up</kbd> <kbd>Page Down</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Moves |
| <kbd>Enter</kbd> | Signs in, edits, adds, or turns the row on or off |
| <kbd>Space</kbd> | Turns a provider or a setting on or off |
| <kbd>D</kbd> or <kbd>Delete</kbd>, twice | Removes an API key |
| <kbd>R</kbd> | Checks everything again |
| <kbd>Esc</kbd> | Cancels a sign-in that's waiting, or closes the settings |
