# Sidebar v2: Areas

Linear: PLX-789. Visual reference: `sidebar-v2-prototype.html`, a single page you can open in a browser. Build what it does, but in the app's own components and styles.

## Start here

1. Run `git fetch origin` and branch from the **latest `origin/develop` at the time you start**. Do not use, rebase, or copy code from `feature/PLX-789-sidebar-v2` or any earlier sidebar v2 branch. That build (Views, sections, tags, compact rows, rail) has been replaced by this design.
2. Name the branch `feature/PLX-789-<slug>`, for example `feature/PLX-789-sidebar-areas`, and follow AGENTS.md for commits, PRs, and review.
3. Read the sidebar code as it is on develop before planning: `apps/desktop/src/renderer/Sidebar.tsx`, `sidebarPrefs.ts`, `attention.ts`, `stored.ts`, and decisions 0033 (sidebar attention) and 0069 (Spaces). develop moves fast, so this spec describes behavior, not code. When develop already does something listed here, reuse it. When develop disagrees with this spec, follow the spec for the behavior and develop for the code style.

## Problem

The sidebar filters by one repo at a time. Users work across several repos and Spaces at once, for example one client's web and API repos, or a launch that touches the app and the docs. They can't group that work, child threads are hard to spot, and triage takes too many clicks.

## Keep as is

- Thread rows: three lines (repo, title, branch and PR), inline statuses (Needs you, Working, Monitoring, Done, Failed), and the hover actions.
- The Working drawer, the Snoozed and Archived drawers, and Done threads returning to the top.
- Spaces (0069) stay what they are: repo entries for chats with no repository. Areas don't replace them.

## Out of scope

Do not build these: compact density, a collapsed rail or hover-to-expand sidebar, tags, sort and group options, named sections, or auto-archiving merged threads.

## Areas

An area is a named, colored list of threads and Projects that the user picks by hand, from any repo, Project, or Space.

### Rules

- A thread still belongs to its repo, Project, or Space. Areas only add it to other lists. One thread can be in several areas.
- Only top-level threads and Projects are area members. A child thread follows its root parent into every area the parent is in, and its menu says "Follows <parent> into its areas" instead of showing checkboxes.
- Deleting an area never deletes threads. Deleting a thread removes it from every area.
- Names are required, at most 40 characters, and unique, ignoring case.

### Storage

Keep areas in plxd, as 0069 does for Spaces, so mobile and a second desktop see them. Gate it behind an `areas` capability and keep the method names in the same style as `space/create`: create, update (name, color, items), delete, and an event when any of them change. Hide areas in the app when the host lacks the capability. Write `docs/decisions/NNNN-areas.md` covering where areas are stored, the membership rules, and why they are separate from Spaces.

### Choosing an area

- Areas appear in the existing filter button's menu, above Spaces and Repos, in this order: All threads, Areas, Spaces, Repos. Each row shows the number of threads that need you. Typing in the menu filters it. When nothing matches, the menu offers New area "<text>".
- While an area or repo is selected, the filter button stays pressed and shows a dot in the area's color, and the search placeholder reads "Search <area>". Do not put a label inside the search box.
- The filter button shows a small count when threads outside the current area need you.
- ⌃1 through ⌃9 open areas in order, and ⌃0 shows all threads.
- An empty area shows "Nothing in <area> yet" with a Pick threads button.

### Editing an area

- Open the editor from the pencil on the area's menu row, from → on that row, or from New area.
- It has fields for name and color (8 swatches, defaulting to the first unused color), and a searchable picker grouped by repo. Each group has a checkbox that selects every thread in it, with a mixed state. Each item shows its status and dots for the other areas it is in.
- ⌘↵ saves. Delete area asks for confirmation inline.

### Adding threads

- The row ⋯ menu (or right-click) lists every area as a checkbox, plus New area…, which opens the editor with that thread already picked.
- A thread started while an area is open joins it. New Thread shows a "Joins <area>" chip the user can remove, or an "Add to an area" chip when no area is open.
- A row shows small dots for the other areas it is in. The current area's dot is left out.

## Child threads

A parent and its children read as one block. The parent row and a strip under it share one hover and one tint. The strip shows the number of children and, while collapsed, the status of the most urgent child (needs, failed, done, working, monitoring). Clicking the strip expands the children under a left rule.

## Quality-of-life features

1. **Jump to what needs you.** ⌥↓ and ⌥↑, plus an amber pill in the footer showing the count, go to the next or previous thread that needs you. The order is fixed (most recent first) and covers every area, so repeated jumps reach every thread. When the thread is outside the current area, switch to an area that contains it, or to All threads, and show a toast saying so.
2. **Allow or deny from the row.** On hover or focus, a Needs you row whose request is one command shows that command with Deny and Allow buttons. They do the same thing as the buttons in the thread.
3. **Keyboard triage.** On a focused row: ↑↓ move, ↵ opens, E archives, S snoozes, P pins, R renames, A opens the area menu, X selects, and ⌫ asks before deleting. After E or S, focus moves to the row that takes its place. A keyboard button in the footer lists every shortcut.
4. **Multi-select.** ⌘-click toggles a row, ⇧-click selects a range, and X toggles the focused row. A bulk bar offers Archive, Snooze, Pin, Area (checkboxes with a mixed state), and Clear. Esc clears the selection. Projects can't be selected.
5. **Pin.** Pinned top-level threads list in a Pinned section above Projects and Threads, and the row shows a pin icon. Store the pin with the thread in plxd, as `snoozedUntil` is stored.
6. **Back and forward.** ⌘[ and ⌘], plus arrows at the left of the thread header, move through the threads opened in this window. Skip deleted threads, and disable an arrow when there's nothing that way.
7. **Last thread per area.** Switching to an area reopens the thread last opened there, if it is still in the area and not archived.
8. **Search more than titles.** Search matches every word across the title, repo, branch, `#<PR number>`, and the thread's messages. Highlight the matches. When a match is only in the messages, show a one-line snippet under the row. When an area has no matches, offer Search all threads.
9. **Rename.** Double-click a title or press R to rename it in place. ↵ or clicking away saves, and Esc cancels. Add a thread title update to plxd if develop doesn't have one.
10. **Animate moves.** When rows move (a thread finishes, gets pinned, archived, or undone), they slide to their new place, and new rows fade in. A thread that finishes flashes green once. Use the FLIP technique, about 300 ms. No motion when the system asks for reduced motion.
11. **Drawer state per area.** Each area, repo, and All threads remembers which sections and drawers are open. Keep this on this computer, with `stored`.

## Undo

Archive, snooze, pin, rename, delete, area membership, and area delete show a toast with Undo, and ⌘Z undoes the most recent one. Only the newest toast can undo, since an older one would overwrite later changes. Undo restores what the user changed and never a run's progress: a thread that finished in the meantime stays finished.

## Delivery

Two PRs, plxd first:

1. **plxd:** areas behind the `areas` capability, the thread pin, the thread title update if missing, the protocol types, and the decision record. Add focused tests for membership rules, deleting a thread, and capability gating.
2. **App:** everything above. Test area filtering and child membership, the jump order, search matching, and the undo rules. Skip tests that only check that something renders.

Each PR embeds screenshots or GIFs of the change in light and dark. For the app PR, record at least: switching areas, adding a thread to an area, jumping with ⌥↓ across areas, and bulk archive with undo.
