# 0110: A message names other models with `@`, and its agent delegates to them

- Status: accepted; extends the composer's `@` of [0047](0047-thread-search-and-context.md) and [0101](0101-agents-work-across-computers.md)
- Date: 2026-12-23
- Issue: PLX-1766

## Context

Ryan asked to type `@GPT 6.3 Astra` in the composer, see it as a chip with its provider's logo, and have the agent really run that model with Parallax's tools. An agent could already do it with `delegate_task`, but only if the user described the model in words and the agent guessed its provider and id. Left to guess, an agent may use its own subagents, which run only its provider's models, or answer in the model's place.

## Decision

- **The message carries references.** `thread/start` and `agent/send` take `models: [{ backend, model, name }]` beside `computers`, and `turnStarted` keeps them for the transcript. `backend` is the provider instance, so one of two Codex accounts can be named. plxd advertises `modelMentions`, takes at most eight, and drops repeats. Queued, steered, and restarted messages keep them, and editing a waiting message drops those its text no longer names.
- **plxd writes the instruction, and the agent does the work.** Ahead of the message it lists each model with the exact target, and tells the agent to call `delegate_task` with it, to put only that model's part in the task, not to do that part itself or with its own subagent, and to pass the result on. An orchestrator, or a run that can't write, is refused `delegate_task`, so it's told to use `thread_launch`. The transcript shows the chip, not the instruction.
- **plxd doesn't start the thread itself.** Only the agent can tell which part of a message is for which model, and a message may only talk about one ("is @Fable 5.2 faster?"), which asks for nothing.
- **`@` lists the models the picker offers,** in its order, under the computers and above the threads, with its provider's logo and, when two accounts offer the same one, whose it is. A model's name has spaces, so a space goes on with the `@` only while it still spells one. After a trailing space, as in "thanks @claude ", nothing is highlighted and Enter sends, until the arrows pick a row.
- **The text says `@"GPT 6.3 Astra"`,** and `@"GPT 6.3 Astra (Work)"` when two accounts of a provider offer it, by the account's name in Parallax and never its email. So a name in a message is one model.
- **A draft that moves to another computer** resolves its models there: the same account, or else the same model on another account of that provider. Each agent added over ACP is its own provider, so none stands in for another. A send held during the move resolves when it goes, from that computer's own list. Two that are one model there go as one, and the text takes the name it has there.
- **One that can't be asked** is dimmed, and its name goes as text alone: a model the computer can't run, or any model where plxd lacks `modelMentions` or in a Remote Control session, which has none of Parallax's tools.

## Consequences

- Naming a model costs what a delegated task costs: a child thread, on that model's account.
- The agent decides, so it can still get the split wrong. The delegated task shows in the thread, where the user can see what it was asked.
- A model on another computer can't be named directly. Name the computer and say which model.
- `message.dispatch` has no field for them, as it has none for computers, so such a message goes through `agent/send`.
