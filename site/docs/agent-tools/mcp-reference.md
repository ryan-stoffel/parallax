---
title: MCP tool reference
description: Every tool Parallax gives an agent, by name, with what it does and which agents have it.
sources: [daemon/src/mcp.rs, daemon/src/mcp/thread.rs, daemon/src/mcp/delegation.rs, daemon/src/mcp/triggers.rs, daemon/src/mcp/groups.rs, daemon/src/mcp/device.rs, daemon/src/mcp/computer.rs, daemon/src/mcp/files.rs, daemon/src/mcp/html.rs, daemon/src/mcp/preview.rs, daemon/src/mcp/preview/tools.json, daemon/src/mcp/question.rs, daemon/src/mcp/land.rs, daemon/src/mcp/board.rs, daemon/src/mcp/memory.rs, apps/desktop/src/renderer/steps.ts]
---

These are the tools Parallax gives to agents through MCP, the Model Context Protocol. You don't need the names to use Parallax. They help when you read an agent's instructions, write your own, or wonder what a line in the conversation means.

The server is named `plxd`. Claude Code writes its tools as `mcp__plxd__thread_list`, for example, and other programs use their own form. The server is started for one thread, and no tool takes the caller's ID.

Every thread and orchestrator is offered the tools up to and including [Computer use](#computer-use). Some are refused in places where they can't work, as noted below. The tools after that need an orchestrator, or a repository in the case of memory.

## Threads

| Tool | What it does |
| --- | --- |
| `thread_list` | Lists the threads on the computer, newest first, with their state, model, repository, and branch |
| `thread_read` | Reads a thread's conversation, about 64 KiB at a time |
| `thread_search` | Finds threads by the text of their messages and answers. 20 results unless it asks for more, at most 100 |
| `thread_launch` | Starts a child thread. If there's a repository, it gets a new worktree unless the agent says otherwise |
| `thread_fork` | Copies a thread up to one of its finished turns |
| `thread_send` | Sends a thread a message, after its current turn or into it |
| `thread_wait` | Waits until a thread is idle. 5 minutes unless it asks for more, at most 30 |
| `thread_interrupt` | Stops a thread's running turn and drops the messages that wait in its queue |
| `thread_update` | Renames a thread, archives it or brings it back, or marks it settled |
| `linked_computers` | Lists your computers, whether each is online, and whether it takes work now |

`thread_launch`, `thread_list`, `thread_read`, `thread_wait`, `thread_send`, and `thread_interrupt` can also act on another of your computers. See [Work across computers](/docs/automation/other-computers).

## Delegated work

| Tool | What it does |
| --- | --- |
| `orchestrator_capabilities` | Lists the providers and models that new work can run on |
| `delegate_task` | Gives a task to a new thread in the same worktree, or on another computer, and gets the result |
| `task_status` | Reads the state and result of a delegated task |
| `task_cancel` | Stops a delegated task and the tasks it started |
| `create_threads` | Starts 1 to 20 separate threads in the same worktree. Only for when you ask for that |
| `thread_merge_back` | Brings what was said in a fork or child back to the thread it came from |

In an orchestrator, `create_threads` is refused, and so is `delegate_task` without another computer. This goes for the orchestrator and its subagents. The orchestrator starts subagents with `thread_launch` instead, and can't use it for another computer. When a subagent uses `thread_launch`, it starts an ordinary thread, which isn't part of the orchestrator and doesn't land. That thread has no repository unless the subagent names one.

See [Delegate work](/docs/automation/delegation).

## Thread groups

| Tool | What it does |
| --- | --- |
| `thread_group_list` | Lists the groups in your sidebar and their threads |
| `thread_group_create` | Makes a group, and puts threads in it |
| `thread_group_update` | Renames or moves a group |
| `thread_group_delete` | Deletes a group. Its threads stay |
| `thread_group_set` | Puts threads in a group, or takes them out |

## Schedules

| Tool | What it does |
| --- | --- |
| `schedule_task` | Creates a scheduled task or a webhook |
| `list_scheduled_tasks` | Lists them, with the next run and the last result |
| `update_scheduled_task` | Changes one, or pauses it |
| `delete_scheduled_task` | Deletes one for good |
| `run_scheduled_task_now` | Runs one now. A webhook's prompt is sent with its placeholders unfilled, because there's no request |

See [Schedules](/docs/automation/schedules) and [Webhooks](/docs/automation/webhooks).

## Pull requests

| Tool | What it does |
| --- | --- |
| `link_pull_request`, `pr_link` | Shows a pull request beside the thread |
| `unlink_pull_request`, `pr_unlink` | Removes it. `unlink_pull_request` also stops watching it |
| `list_thread_pull_requests` | Lists a thread's pull requests, and whether each is watched |
| `watch_pull_request` | Wakes the thread when checks fail or pass, someone comments or reviews, or a conflict starts |
| `unwatch_pull_request` | Stops that |
| `pull_request_status` | Reads a pull request, its checks, reviews, and open review threads, and says if it's ready to merge |
| `pull_request_diff` | Reads the changes, or those of some files |
| `ci_failure_log` | Reads why checks failed |
| `pull_request_comment` | Comments on a pull request |
| `pull_request_review` | Comments, approves, or requests changes |
| `reply_to_review_thread` | Replies to a review thread, resolves it, or both |
| `pull_request_edit` | Changes the title or the text |
| `merge_when_ready` | Merges a pull request once it's ready, then wakes the thread |
| `upload_pr_media` | Uploads pictures and videos for a pull request |
| `github_budget` | Says how many requests to GitHub are left |

There's no tool to open a pull request. An agent does that with `gh`. These tools don't ask you first, so tell an agent when it must not comment, approve, or merge. See [Pull requests](/docs/git/pull-requests) and [Pull request watches](/docs/automation/pull-request-watches).

## Secrets

| Tool | What it does |
| --- | --- |
| `request_secret` | Asks you for a secret on a card |
| `use_secret` | Gets a secret you saved in Settings, as a private file |

See [Secrets](/docs/agent-tools/secrets).

## Showing things

| Tool | What it does |
| --- | --- |
| `present_files` | Shows files in the conversation, to open or download |
| `html_render` | Shows an HTML page in the conversation |
| `html_preview` | Takes a picture of an HTML page, for the agent to check |

See [Files an agent shows you](/docs/agent-tools/files) and [HTML pages in a thread](/docs/agent-tools/html).

## Browser

| Tool | What it does |
| --- | --- |
| `preview_open`, `preview_close` | Opens or closes a tab |
| `preview_list`, `preview_status` | Lists the thread's tabs, or describes one |
| `preview_navigate` | Goes to an address or to the port of a dev server |
| `preview_snapshot` | Reads the page, its console, and its network requests, with or without a picture |
| `preview_click`, `preview_hover`, `preview_drag`, `preview_scroll` | Uses the mouse |
| `preview_type`, `preview_press`, `preview_select` | Types text, presses a key, or picks from a list |
| `preview_upload`, `preview_dialog` | Gives files to the page, or answers its dialogs |
| `preview_resize`, `preview_set_appearance` | Changes the size, or light and dark |
| `preview_evaluate` | Runs JavaScript in the page |
| `preview_wait_for` | Waits for an element, a text, or an address |
| `preview_recording_start`, `preview_recording_stop` | Records a video of the tab |

See [Browser](/docs/agent-tools/browser). These don't work on Windows.

## Devices

| Tool | What it does |
| --- | --- |
| `device_list` | Lists simulators and emulators |
| `device_open` | Starts one, or takes the one that's running |
| `device_screenshot` | Takes a picture of its screen |
| `device_close` | Lets go of it, and can shut it down |

See [Simulators and emulators](/docs/agent-tools/devices).

## Computer use

On macOS only:

| Tool | What it does |
| --- | --- |
| `computer_list_apps` | Lists the apps that are running. This one doesn't ask you |
| `computer_get_app_state` | Reads an app's front window, and opens the app if needed |
| `computer_click`, `computer_drag`, `computer_scroll` | Uses the mouse in the app |
| `computer_perform_secondary_action` | Uses another action of a control, such as its menu |
| `computer_type_text`, `computer_press_key` | Types text, or presses a key |
| `computer_set_value` | Sets the value of a field or slider |

See [Computer use](/docs/agent-tools/computer-use).

## Memory

| Tool | Who has it | What it does |
| --- | --- | --- |
| `memory_read` | Threads in a repository, and everything in an orchestrator | Lists or reads notes |
| `memory_propose` | The same | Suggests a note, for you or the orchestrator to accept |
| `memory_write` | Orchestrators | Writes a note |

See [Memory](/docs/orchestrators/memory).

## Only in an orchestrator

| Tool | Who has it | What it does |
| --- | --- | --- |
| `read_context`, `write_context` | The orchestrator and its threads | Reads and writes shared files such as `plan.md` |
| `ask` | Its threads | Asks the orchestrator, and goes on with an assumption |
| `answer` | The orchestrator | Answers such a question |
| `escalate` | The orchestrator | Passes the question to you |
| `board_add`, `board_update`, `board_remove` | The orchestrator | Changes the board |
| `land` | The orchestrator | Queues a thread's finished work for the integration branch |
| `checks_propose` | The orchestrator | Suggests the command that tests the integration branch, which you confirm |

See [Orchestrators](/docs/orchestrators).

## Limits

| Limit | Value |
| --- | --- |
| A message or task | 64 KiB |
| A shared file | 1 MiB |
| One answer from a tool | 256 KiB |
| Calls at the same time, in one thread | 16 |
