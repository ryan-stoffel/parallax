# 0113: An orchestrator is a stack of cards in the sidebar

- Status: accepted, as an experiment; amends [0093](0093-orchestrator-threads-and-projects.md)'s "Its row is a thread's" and [0094](0094-sidebar-modes-drafts-pins.md)'s one row card
- Date: 2026-12-23
- Issue: PLX-1769

## Context

An orchestrator's row looked like any thread's (0093), so the sidebar didn't show which rows were running a set of threads, or how many. On 2026-12-23 Ryan asked to try a new look: a stack of cards that grows with the threads an orchestrator has going, more polished than the sketch he pointed to.

## Decision

### What the cards count

An orchestrator's row is a card, with the edge of one more card under it for each of its **open** threads: those waiting on the user (a question, a permission, or a secret), working, or finished or failed with news the user hasn't read. These are the groups its Threads tab lists above Earlier (0112), so the two always agree. A thread leaves the pile when it's read, not when it finishes, since a finished one is what the user has something to do about.

At most four edges show, two on a compact row. Past that nobody counts them, and the card's own line has the number. An archived orchestrator has none.

### One line says what's going on

Under the name is one line: the most urgent thing, then the next if it fits.

| It has | The line |
| --- | --- |
| A request of its own | Needs you · 2 threads too |
| Threads that wait on the user | 2 threads need you · 1 working |
| Threads that failed | 1 thread failed · 3 working |
| Threads at work | 3 threads working · 2 to review |
| Only finished threads to read | 2 threads to review |
| Nothing going on | its repository, and its age at the end of the name's line |

A snooze's end or a usage limit's reset comes before all but a request. The line never says that no threads are doing something. Everything else that goes by a row's state goes by its card's: the counts of what needs the user, the jump to the next one, a folded group's dot, waking from a snooze, and auto-archive. Its branch, computer, and account moved to the card that shows on hover, which also names up to five open threads.

### It keeps its place

The space under a card is one height while any thread is open, so the list doesn't move with each thread. It moves only when the first one opens and the last one is read. Cards slide out from under the pile and back in when the number changes, unless the system asks for reduced motion.

An orchestrator at work stays in the list. With the Working section on, other working threads still move there, but that section starts folded, and it would hide a stack just when it has the most to show. On the icon rail (0111), Working still lists orchestrators, since the rail has no list to keep them in.

### The sidebar knows what's unread

Read state is an orchestrator's inbox (0043), which the app loaded only for the open one. The shell's snapshot now has `unread`, every orchestrator's unseen inbox items, and the app keeps it current from the `inbox.added` and `inbox.seen` events. A plxd without it sends no `unread`. Then the stack counts only threads at work or waiting for a permission or a secret, never a guess. Once that plxd is updated, the app asks it for a fresh snapshot, whatever it could replay.

## Rejected

| Option | Why not |
| --- | --- |
| Count only running threads | A thread that finished or failed would leave the pile at the moment it needs a look. |
| One edge per thread, without a limit | A dozen edges make each row twice as tall, and can't be counted by eye. |
| A card per thread, with its title | It's the Threads tab again, in the narrowest part of the window. |
| Tilted, overlapping, or shadowed cards, as in the sketch | They blur at this size, and each row would need more room than its text does. |
| A status pill beside the thread count, as in the sketch | It says the same thing twice. |
| Let the pile's height follow the count | Every thread that starts or is read would move the whole list. |

## Consequences

- Ordinary threads' rows don't change.
- An orchestrator's row no longer shows its pull requests or diff counts. They're in its Threads tab.
- To undo the experiment, remove `StackCard.tsx` and its styles, and draw `RowCard` again. The snapshot's `unread` can stay.
