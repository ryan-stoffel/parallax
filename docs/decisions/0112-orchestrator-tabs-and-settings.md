# 0112: An orchestrator greets, keeps Threads and Context open, and has its own settings

- Status: accepted; amends [0083](0083-project-surfaces.md)'s Project and Knowledge tabs, and [0044](0044-project-memory.md)'s memory files
- Date: 2026-12-23
- Issue: PLX-1765

## Context

On 2026-12-23 Ryan asked for four changes to orchestrator threads, pointing to Claude's projects for each:

- A new one should speak first, name itself, and suggest how to begin.
- Its side panel should have a Threads tab and a Context tab that can't be closed, and a + beside them with the usual views.
- The Thread details button should be a gear that opens its settings. Ordinary threads keep Thread details.
- Those settings should hold its default models on any provider, instructions for its threads, its name and icon, notifications, and memory.

Before this, a new orchestrator opened on an empty chat, its panel had an Orchestrator tab and a Knowledge tab, and its settings were a page in Settings › Orchestrators.

## Decision

### The app writes the greeting

Until the first message, the chat shows one sentence and three suggestions. The sentence greets the user by first name, names the orchestrator, and mentions what it was given: a goal, files, or a repository. The suggestions fit the same facts, so it only offers to summarize files when there are some. Picking one puts its message in the composer, to edit or send.

No agent runs for it, so it's there at once, costs nothing, and works offline. It isn't in the transcript, and the agent never sees it.

### Threads and Context stay in the side panel

| Tab | What it holds |
| --- | --- |
| Threads | The orchestrator's threads as Needs you, Working, To review, and Earlier, with search, a filter, and a button that starts one by hand. A thread's question is answered in its row |
| Context | Plan (the board, `notes.md`), Files (what the user added and what agents wrote), and Memory in a few lines, with Manage for the rest |

Neither has a close button. The panel still hides, and + still opens Browser, Device, Terminal, Files, Diff, and Pull requests beside them. The Knowledge tab is gone: its memory is a page of the settings.

### The gear opens the orchestrator's settings

The pages are General (name, icon, thread instructions, models), Notifications, Memory, Landing, Access and limits, and Archive and delete. Settings › Orchestrators shows the same sections, apart from memory.

Each control saves as it changes, and a text field as it's left. Leaving the dialog, or that part of Settings, saves a field still being typed in, and never one nobody typed in, since its value may have changed on another computer. Text that fails to save stays in its field with the reason, Retry, and Revert, and leaving asks before losing it. A thread opened from outside Settings, as from a notification, closes it without asking, after saving what it can.

### An orchestrator has two model settings

Behind `orchestratorModels`, an orchestrator has `runModel` and `childModel`, each a provider instance with an optional model and effort:

- **`runModel`** is what its own run takes on its next message. The run has it from then on, so plxd clears the setting once a turn takes it. A model the user picks in the composer replaces it, and an effort picked alone goes with it. If a turn nobody is watching can't start on it, plxd goes on with the model the run had and says so in the transcript.
- **`childModel`** is what a new thread starts on when neither the user nor the orchestrator names an account or a model. Unset, the worker default decides, as before.

`orchestrator/update` refuses an instance that isn't there, or for `runModel` one that can't run an orchestrator. An empty `backend` clears either.

### Thread instructions are a memory file only the user writes

Behind `orchestratorInstructions`, `instructions.md` in an orchestrator's memory says how to work, as the brief says what to do. It's at most 32 KiB, and agents can read it but not write it, under any spelling the disk takes for the same name.

- Each new thread has all of it in its first message.
- The orchestrator has it in its system prompt, where it and the brief share 8 KiB, and up to 4 KiB of it in the first message of each new session ([0079](0079-coordinator-continuity.md)). What doesn't fit is cut, with a note of where to read the rest.
- A change reaches a running orchestrator with its next message, as a changed brief does (0111). Threads already running keep what they started with.

### Notification switches belong to the computer

Needs you, Finished, and Failed can each be turned off for one orchestrator and its threads. They're kept in the app, since another computer connected to the same host may want something else. They only narrow what Settings › General allows.

## Rejected

| Option | Why not |
| --- | --- |
| Starting the agent to write the greeting | It would take seconds, spend usage on every new orchestrator, and fail when signed out or at a limit. |
| Suggestions that send at once | Several end where the user has to finish them, and a stray click would start work. |
| `runModel` as a lasting override | Two places would then say what the run is on, and the composer's own choice would seem to be ignored. |
| Instructions as a column on the orchestrator | Memory already has reading, writing, revisions, and a size limit, and agents already know how to read it. |
| Notification settings in plxd | They're about this computer's alerts, and the app decides those already. |

## Consequences

- An `instructions.md` an agent wrote in an orchestrator's context folder before this is now read as the user's. The name had no meaning until now, so there should be few, and General shows what's in it.
- Long instructions cost tokens in every thread, up to 32 KiB each, and leave the brief less room in the orchestrator's system prompt.
- An older plxd has neither capability, so its orchestrators' settings leave out models and instructions, and the greeting and the tabs work as they do here.
