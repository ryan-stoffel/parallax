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

After trying it the same day, he asked for the main chat to be where the user mostly works: a thread opened from the list should show in the side panel, the chat should show only the conversation and what's going on, and the list and the settings should be easier to read.

Before this, a new orchestrator opened on an empty chat, its panel had an Orchestrator tab and a Knowledge tab, and its settings were a page in Settings › Orchestrators.

## Decision

### The app writes the greeting

Until the first message, the chat shows one sentence and three suggestions. The sentence greets the user by first name, names the orchestrator, and mentions what it was given: a goal, files, or a repository. The suggestions fit the same facts, so it only offers to summarize files when there are some. Picking one puts its message in the composer, to edit or send.

No agent runs for it, so it's there at once, costs nothing, and works offline. It isn't in the transcript, and the agent never sees it.

### Threads and Context stay in the side panel

| Tab | What it holds |
| --- | --- |
| Threads | The orchestrator's threads as Needs you, Working, Failed, To review, and Earlier, with search and a filter. A thread's question is answered in its row, or over its composer once it's open, and a thread opens in place of the list |
| Context | Plan (the board, `notes.md`), Files (what the user added and what agents wrote), and Memory in a few lines, with Manage for the rest |

Neither has a close button. The panel still hides, and + still opens Browser, Device, Terminal, Files, Diff, and Pull requests beside them. The Knowledge tab is gone: its memory is a page of the settings.

Nothing in the panel starts a thread. The orchestrator does that, so the user asks for work in one place. A thread started another way, as from a script, still lists.

### The orchestrator's chat stays in the main pane

A thread opened from the list, or from a line, link, or request in the orchestrator's chat, opens inside the Threads tab. "Threads" over its title goes back to the list, and it has a transcript, a composer, and requests of its own. A button there opens it in the main pane as an ordinary thread, which is also how the rest of the app opens one. What the side panel's Diff, Pull requests, and Thread details show, and where Changes sends a comment, follow the thread that's open.

Find, and the shortcuts that act on a chat, go to whichever of the two chats was used last, or to the orchestrator's when the other isn't on screen. A request from a thread that isn't on screen, its tab included, is pinned in the orchestrator's chat.

Opening a thread there marks its news read. What waits on the user stays unread until it's answered, and plxd marks it seen then, wherever the answer came from, and says so with `inbox.seen` ([0043](0043-project-inbox-and-autonomy.md)).

### The chat is quiet

The orchestrator's chat shows:

- each prompt and its answer, which is the turn's last message
- the threads a turn started, as lines with their state now, which open them
- in place of the message plxd wakes it with ([0043](0043-project-inbox-and-autonomy.md)), a line for each thread it names: Finished, Failed, Asked a question, Started, or Stopped
- while a turn goes, one line that says what it's doing and for how long
- between turns, how many threads are working and how many need the user

What was left out is behind "N steps" on the answer, or behind that one line while the turn goes: tool calls, earlier messages, the requests the user allowed, denied, or answered, and the message plxd woke it with. An error, a file or page the agent presented, and a turn that was stopped always show. The app decides all this from the same transcript, so nothing is lost and the agent isn't told. Settings › Appearance › Chat › Quiet orchestrator chats turns it off, and ordinary threads keep their own Tool calls setting.

### The gear opens the orchestrator's settings

The pages are General (name, icon, thread instructions, models), Notifications, Memory, Landing, Access and limits, and Archive and delete. A page is flat: its title, then settings with a rule between groups, and no boxes. Settings › Orchestrators shows the same sections in its own cards, apart from memory.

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
| Opening a thread in the main pane | The orchestrator's chat went away each time, and getting back took a click. |
| Asking the orchestrator to write less | It would change what later turns can read, differ between models, and leave out what the user may want to check. |
| Notification settings in plxd | They're about this computer's alerts, and the app decides those already. |

## Consequences

- An `instructions.md` an agent wrote in an orchestrator's context folder before this is now read as the user's. The name had no meaning until now, so there should be few, and General shows what's in it.
- Long instructions cost tokens in every thread, up to 32 KiB each, and leave the brief less room in the orchestrator's system prompt.
- An older plxd has neither capability, so its orchestrators' settings leave out models and instructions, and the greeting and the tabs work as they do here.
