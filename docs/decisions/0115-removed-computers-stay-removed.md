# 0115: A removed computer stays removed until it's set up again

- Status: accepted; amends [0091](0091-connect-over-relay.md) (what Remove tells the other computers) and [0101](0101-agents-work-across-computers.md) (when a computer's agents lose access)
- Date: 2026-12-27
- Issue: PLX-1393
- Amended by: [0116](0116-same-account-devices.md). Remove and Revoke also turn `requireApproval` on, on every computer that hears of them, since a removed one is still signed in and new keys otherwise join by themselves. Each `plxd` now also sends what it removed whenever it connects to the relay and asks the others for theirs, so a computer that was off no longer waits for one of the user's apps to copy the lists. A computer trusted on its own proof is kept in `joinedHosts`, which has no count and is never copied

## Context

Each `plxd` keeps the account's access lists, and the user's apps copy them between the computers they reach (0091). The lists only grow, so they merge with no clock. For a device's key that works: a removed key stays in `removedClients` for good, and a device removed by mistake makes a new one.

A computer's key can't be replaced like that. Its thumbprint is its relay id, which its data, routes, and pins hang on. So a computer needs a removal that lasts and that the user can take back, and the lists had no record of either.

A lost laptop also has two keys: its app's device key, which Revoke covers, and its `plxd`'s computer key, which its agents use on the user's other computers (0101) and Remove covers. Revoke said nothing of the second one.

## Decision

- **Each computer's removals are counted.** `hostRemovals` maps a relay id to a number, kept beside the other lists and copied with them. Odd means removed. Even, from 2 up, means added back. A computer that isn't in it was never removed.
- **The higher count wins a merge.** A side that is behind on a computer has its `approvedHosts` and `allowedHosts` entries for that computer ignored, so a computer that was off during a removal takes the removal when it syncs, and can't undo it. Level sides join as before. The result is the same in any order, with no clock.
- **Only the user raises a count.** Remove goes to the next odd number. Typing the computer's setup code, or Allow after comparing codes, goes to the next even one. Copying lists never does. `access/forgetHost` on a computer that's already removed goes up by two, so it also beats a return this `plxd` hasn't heard of. If the user removes a computer in one place and sets it up in another while the two can't hear each other, the higher count holds, and they can repeat the other.
- **A removal acts at once.** Whichever way it arrives, `plxd` drops the computer from both lists, ends its agents' sessions, closes its own connection to it, and deletes its saved session for it. `POST /api/auth/peer` refuses it from then on. A new count also clears a refusal of its agents on one computer (0101), so setting it up again lets them back in there.
- **Online computers hear it through the relay.** `access/forgetHost` sends a statement signed with the host key, as a device's removal does (0091, PLX-1367), under a tag of its own that covers the account, each relay id, and its count. A receiver takes it only from a signer in its `approvedHosts` and not its `allowedHosts`, only with odd counts, and only when the count is higher than its own. It doesn't pass it on. Replaying an old one changes nothing, since a return has a higher count. The relay passes it on unread and needs no change.
- **A computer's own word doesn't bring it back.** Apps ignore what a computer's list says of that same computer, and take no lists from one that another trusted list says is removed, apart from the other removals it knows of. Two computers that removed each other are both out, until the user sets one up again.
- **The phone keeps the counts it learned** from computers it proved, with its own trust. It then drops the removed computer's session, trust, and marks, and counts as one more list when it copies. When the user types or allows a computer's code there, its count goes above any that a connected computer gave, proved or not. A computer the phone paired on the local network, with no account, isn't known by its relay id there, so these rules don't reach that pairing. Revoke the phone's pairing on that computer, or remove it on the phone, to end it (PLX-1975).
- **Revoke asks first, and offers the rest.** The dialog asks which of the user's computers the device is, picking the one with the same name when there is exactly one. With one picked, it offers **Revoke device only** and **Cut off everything**, which also ends the other sessions here with its name, unless another computer has that name, removes it from every computer's lists, and takes it off the account. The computers drop it before the relay is asked, and still do when the relay refuses. The text lists those sessions, and says to revoke any other entry for that computer. It names what stays: SSH keys, Tailscale, and accounts signed in on the laptop. The app there also stays signed in to the Parallax account. Signing out another device is PLX-743. A browser on `app.parallax.codes` has no computer key, so its Revoke acts at once as before.

### Older versions

`plxd` says `hostRemovals` in its capabilities when it keeps counts.

- **An older `plxd`** drops the field and joins lists as it did. An app that knows the counts calls `access/forgetHost` on it for each removed computer it lists, at every sync, so it ends up right whenever such an app reaches it. It ignores the new statement, so it isn't told through the relay.
- **An older app** copies lists without counts. A newer `plxd` reads that as count 0, so nothing such an app copies brings back a removed computer. Setting a removed computer up again takes an app that knows the counts, and a `plxd` beside it that keeps them.
- **A `plxd` that goes back to an older version** loses its counts until it's updated and synced again.
- Counts start with this version. A computer removed before it has none.

## Considered

- **A `removedHosts` list like `removedClients`.** A computer could then never come back without a new identity, and would lose what hangs on its relay id.
- **The time of each change.** Two computers' clocks can differ, and a wrong one would decide who has access.
- **Letting the relay decide.** It keeps a `removed` list per user (0091, PLX-1351), but 0091 trusts it with no approval, and a computer on a LAN may never ask it.
- **Revoke that always removes the computer too.** A device is sometimes revoked to make a new key on a computer the user keeps, and names alone can't tell which computer it is.

## Consequences

- A computer that's off, or that has `relay` off, still learns of a removal only when it comes back and one of the user's apps reaches it.
- A lower count is ignored without a word, so a list that seems to miss an entry is often one that is behind. `access/get` shows the counts.
- The counts are never deleted. Each takes about 50 bytes per computer the user ever removed.
- `plx connect remove`, run on the computer that leaves, takes it off the relay and counts nothing. Remove on another computer is what the lists record.
- The phone's own Revoke doesn't offer the full cut-off yet (PLX-1970).
