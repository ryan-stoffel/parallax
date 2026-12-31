# 0116: Devices on the same account connect by themselves

- Status: accepted, by Ryan's decision of 2026-12-27. Replaces Ryan's call 1 in [0091](0091-connect-over-relay.md) as the default, and amends its Access section, [0108](0108-hosted-browser-client-guest-links.md) (who still needs an Allow), and [0115](0115-removed-computers-stay-removed.md) (what else Remove does)
- Date: 2026-12-27
- Issue: PLX-1798

## Context

Until now a device signed in to the user's account still needed one approval, by comparing or typing a 6-digit code (0091). Most people click Allow without typing anything, and a computer added that way was only partly trusted, because a click doesn't prove which computer answered. Agents couldn't work across the two, no direct connection opened between them, and nothing on screen said why.

Ryan decided on 2026-12-27: "Clicking Allow without the code gives only partial access. T3 connects same-account devices automatically. so we are like t3code by default."

T3 trusts its relay here: one that is taken over can catch a token and use it. We wanted T3's behavior without that. The approval did one job, which was to show that a key belongs to one of the user's own devices. The sign-in can do that job itself.

Three keys and tokens matter below:

- **D, the device's key.** Each app has one, and proves it holds it on every sign-in (DPoP, 0065).
- **H, the computer's key.** Each `plxd` has one. Its thumbprint is the computer's relay id, and every connection to the computer is pinned to it.
- **The access token** Clerk gives a signed-in app. It says who the user is and names no key. The relay sees one each time an app connects.

## Decision

A device or computer signed in to the user's account connects by itself, in both directions, with full access. It shows the user's computers a proof, signed by Clerk, that the user signed in on that very key. `requireApproval`, a setting on each computer that's off by default, brings back 0091's codes there.

### The proof

OpenID Connect lets an app put a `nonce` in its sign-in, and the provider must repeat it in the ID token it signs. We put the keys there:

```
nonce = base64url(SHA-256("parallax-account-keys\ndevice:<D>\ncomputer:<H>"))
```

A device with no computer of its own, such as a phone, leaves `<H>` empty, and `plx connect` leaves `<D>` empty. The proof is the ID token with the thumbprints it was made for. `plxd` accepts one when all of this holds (`check_proof` in `daemon/src/clerk.rs` and in `daemon/src/server/remote/access.rs`):

- Clerk signed it, with a key Clerk publishes and this `plxd` carries (below).
- `iss` and `sub` are an account **this computer is signed in to itself**. They're never compared only with the token sent beside it.
- `aud` is the one application that makes proofs, "Parallax Devices", and nothing else.
- `nonce` is the hash of the thumbprints beside it, and the key in front of `plxd` is one of them.
- It has a `sid`, which only a browser sign-in gives.
- `iat` isn't in the future.

Its `exp` is ignored on purpose. The proof says whose key this is, which doesn't change after a day. Whether the device is still signed in is shown each time by an access token under 60 seconds old, which every sign-in still needs, and whether it's still wanted is what Remove is for. With a day's limit, a server set up a month after the phone signed in would refuse the phone.

A proof isn't a secret. The relay carries it, and it's useless to anyone who doesn't hold the key it names. No sign-in takes it as a token, since it names an application neither `plxd` nor the relay takes tokens from.

**We checked that Clerk does this.** Its documentation lists `nonce` among the ID token's claims, though its discovery document doesn't. Real sign-ins with the test account on the development instance returned it unchanged.

### A second sign-in step, in an application of its own

"Parallax desktop", the OAuth application the apps sign in with, can't make proofs. It offers the device grant, where a link opened on one computer signs in another, and that flow can't carry a key. So each Clerk instance has one more application, "Parallax Devices", which allows only `openid`, requires PKCE, and offers no device grant. The apps use it for the proof and nothing else, and throw its access token away.

So signing in takes two Allows in the browser, one after the other in the same tab. The app says so before it opens the browser, and what the second one is for. Closing the second page leaves a working sign-in. Back in the desktop app, a new computer then offers Finish signing in, and Use a code instead, which takes a code as before. The phone shows the code by itself, and has Finish signing in under Settings > Connections.

- **The consent page stays on**, though it costs that second click. Any program on a computer can start a sign-in that returns to `127.0.0.1`. With no page to agree to, one could have Clerk sign its own key while the user is signed in to Clerk in their browser, with nothing shown.
- **The refresh token is thrown away first.** Clerk always issues one, even unasked, and whoever holds it can ask for an ID token with any `nonce`. So the app revokes it in the step that receives it, before it looks at the ID token. If Clerk doesn't confirm that, the app keeps nothing from this step, and goes on trying to revoke it from memory. What's left is a token that existed only in the memory of an app that then quit, at a moment Clerk was failing.
- **`sid` is a second barrier.** ID tokens made from a refresh token had none in any of our tests, so a caught refresh token names no key. Clerk doesn't document this, so it isn't the only barrier.
- **Before each release, `scripts/ci/check-clerk`** asks both instances from outside for a device code and for a sign-in without PKCE. Either one working stops the release, because no test here would notice a changed switch in Clerk's dashboard. When Clerk doesn't answer, it warns and the release goes on.

### Only the keys we carry may sign a proof

`plxd` fetches Clerk's public keys from `clerk.parallax.codes`, which is on the same Cloudflare account as the relay. 0108 describes what that means: whoever takes over that account can publish keys of their own there and forge any token, and only the user's Allow stops them. A proof has no Allow behind it. So `plxd` carries the thumbprints of the keys Clerk may sign one with (`PROOF_KEYS`), and a proof needs a key that is both published and carried.

Clerk changes an instance's key only when its owner asks for it in the dashboard, and publishes the next one beforehand. Both instances' present and next keys are carried, so that change needs no release. After a later one, new devices would fall back to codes until `plxd` updates. `check-clerk` warns when Clerk publishes a key we don't carry. The development instance's keys count only on a `plxd` set up for that instance, so an account from before the move to production proves nothing. Access tokens aren't covered, since one still gets nothing without an Allow. PLX-1632 tracks those.

### A device gets in

The app sends its proof with its sign-in (`POST /api/auth/account`), beside the fresh access token and the DPoP proof from its key, which all have to be there as before. With `requireApproval` off, a good proof that names D, and an answer from each of the account's other online computers (below), `plxd` adds D to `joinedClients` and gives it a session with full access, the same as a device the user allowed: threads, terminals, files, and the computer's localhost sites (0117). In every other case the sign-in goes on as 0091 has it: a request that waits for an Allow. An older `plxd` ignores the proof and does the same.

### A computer is trusted

Computers have to trust each other before their lists of devices and removals count, before their agents work on one another (0101), and before they open direct connections (PLX-1785). 0091 kept a computer added with Allow alone out of all that, because a relay that was taken over can put a made-up computer in the user's list.

Now each `plxd` sends the others a report: its proof if it has one, everything it has removed or made read-only, whether it requires approval, and a question, what did you remove? The whole report is signed with H, with the account and the time in it. One that was changed on the way, made for another account, or signed more than 10 minutes ago counts for nothing. It travels as a removal does (0091, PLX-1367), so the relay needs no change, and an older `plxd` finds nothing removed in it and does nothing.

A `plxd` that gets a good proof naming the key that signed the report adds that computer to `joinedHosts`, once every other online computer has answered, and from then on treats it as one that was approved with a typed code. That includes one the user once added with Allow alone.

- **Each computer finds this out for itself.** `joinedClients` and `joinedHosts` are never copied to another computer, and don't touch 0115's counts. If they did, a computer that's behind could bring back one that was removed.
- **An approved device can vouch for its own computer.** Where a computer requires approval, a device that has full access there may send its proof with the lists it copies (`access/merge`), and the computer named in it is trusted. That device could already add any computer there, so this gives it nothing new. The proof alone, from a computer's report, isn't enough when it names an approved device, because nothing in it shows that this device agreed. A person with the user's sign-in could put any thumbprint in it.
- **`agentWork` is still separate** and still off by default (0101).
- **Reports can't crowd out a removal.** The relay passes on 30 statements a minute from each computer and drops the rest without saying so. `plxd` sends at most 24, removals first, and answers can use only half of those. One report answers every question that came in meanwhile, and computers with no proof that nobody approved get at most four answers a minute between them.

### A server set up over SSH

`plx connect` with a browser on the same computer makes a proof as the app does. Over SSH there's no browser to return to, so it signs in with the device grant, which can't name a key. Such a server knows whose account it's on, so it can check others, but it can't show them anything of itself.

| | Without a proof |
| --- | --- |
| The user's devices open its threads, start agents, and use its terminals, files, and localhost sites (0117) | Yes, with full access. It checks their proofs |
| Agents on another computer work on it, or its agents on another computer | Not yet |
| Its lists of devices and removals count on other computers | Not yet. A removal there turns on Require approval on the others |
| Direct connections across networks | Not yet. The LAN, Tailscale, and the relay work |

It can't be otherwise. To the user's other computers, a server like this and one a relay made up look the same, and trusting its lists would let the relay add a key of its own everywhere.

Two things settle it. When the desktop app also reaches the server as one of the user's own SSH hosts, the server signs a random challenge there with H, and the app trusts that match with no step for the user, since the relay never touches that connection. **It never asks, also with Require approval on.** Adding an SSH host is the user's word that the server is theirs. Otherwise the user types the setup code the server shows, once, and only when they want agents to work across the two.

There's room for a third: the command from Add computer could carry a one-time code, which the app would then type for the user. That needs a `plx-cli` that knows the option to be published first, so it isn't in this change.

### Browsers

`app.parallax.codes` stays as 0108 has it: off on each computer until the user turns it on, one Allow with matching codes, and read-only unless the user says otherwise. Its sign-in carries no key, and it loads its code from a website each time. If `plxd` took a sign-in with no proof from a browser, anything holding a caught token could claim to be one.

### Require approval, and staying removed

A removed laptop is still signed in to the account, so on its own, joining would let it straight back in under a new key. So **removing a device or computer, or making a device read-only, turns `requireApproval` on**, on that computer and on every other that hears of it. The dialogs say so. There's no box to untick, since one couldn't reach a computer that's offline. The user can turn the setting off again on each computer once the danger has passed.

With it on:

- A new device or computer waits for the user with 0091's codes. What's already in stays in.
- An approved device can still vouch for its own computer, as above. A computer can't bring a new device in.
- The desktop app still trusts the user's own SSH hosts without asking, as above.
- The user's own switch isn't copied to the other computers. A device that gets in at a computer with it off can run anything there, and what that computer is trusted with elsewhere comes with it. **Someone who wants the protection should turn it on everywhere.** Remove does that by itself.

Turning it off covers everything removed until then. A later removal turns it on again. An app that copies lists between computers says when none of them requires approval, so an old removal doesn't turn it on at a new computer.

**Signing out has the same effect while it lasts.** When the user signs out in the desktop app, or the sign-in is revoked, the app tells its own `plxd` (`access/signOut`). From then on that `plxd` takes no proof, from a device or from a computer, over any route, and shows none of its own. There's nothing to switch meanwhile, so `host/settings` leaves `requireApproval` out, and the app shows no switch. Something new waits for an Allow, as with Require approval on. What's already in stays in, and removals still come and go. Signing in again on that computer, in the app or with `plx connect`, ends it. A `plxd` that's away hears it from the app once it's back, and so does one whose app was already signed out before it was updated. `plx connect remove` tells its `plxd` the same. `plx connect unlink` turns the relay off, and then no account sign-in counts there at all. On a computer signed in with `plx connect` alone, proofs count and the app shows the switch, though nobody is signed in to the app.

These close the ways around it:

- **A computer that was off during a removal.** Nothing joins by itself until every other computer the relay lists as online has answered, on this connection to the relay. **Silence never counts as "nothing was removed".** When one doesn't answer in time, the sign-in goes on with a code, and both screens name the computer that was silent. A `plxd` from before this decision never answers, so that's also how the user learns which one to update. An answer counts once what it says is saved, and then for as long as this connection to the relay lasts. A later removal is sent to each computer as it happens, so one the relay loses goes unnoticed until this computer connects again or an app copies it.
- **A computer that isn't trusted yet.** What it says it removed is not kept, since it may be made up, or the thief's own. It does turn `requireApproval` on, once for each thing removed. So a new server on an account with a removed device asks from the start. The worst a false one can do is bring the codes back. After 200 things removed, only what was let in here still counts from such a computer, so made-up ones can't keep turning it on. What a trusted one says always counts.
- **A computer that left the account.** When the relay says that one this computer knows was removed, and no other computer told it so, that counts as a removal too. The relay also says it of a computer that moved from the development instance to production, so moving one may turn `requireApproval` on for the others.
- **Removing a computer for good by its count.** A computer takes another's count of removals (0115) only up to 100 past its own, in `plxd` and in the apps. So whatever count a computer names, one that was removed can be set up again. A trusted computer can raise the count again each time, and so remove the other one again. Removing that computer stops it, as its word no longer counts then.
- **The computer of a removed device.** A computer that joined with a proof naming a device is forgotten once that device is removed or made read-only. Otherwise its lists could approve the device's next key.
- **Another account.** When a computer is signed in to another account, everything that joined by itself on the last one is forgotten and its sessions end. What was still waiting to join then doesn't get in, as the account is checked again in the write that lets it in. Devices the user approved by hand stay, as before.
- **An update.** A computer that already has something removed, or a device that was made read-only, starts with `requireApproval` on. A browser doesn't count, as it starts read-only and never joins by itself. Computers and apps tell each other which keys are browsers'. A key the user made read-only here still counts as a device's, even if another computer calls it a browser's.

A device removed by mistake comes back as before: Start over with a new key in its own Settings (PLX-1400), then an Allow or a typed setup code. A computer comes back when it's set up again (0115). A removed browser has no way to start over yet (PLX-2000).

### The user sees who joined

`access/get` lists what joined, and the desktop app shows a notice of whatever is new, with Remove. It stays until the user closes it or removes the device, and comes back after a restart of the app while the device is on that list. A window that isn't in front sends a system notification. With every window closed, as macOS allows, nothing is sent, and the notice is there when one opens. On a computer the app sees for the first time, such as a new server, it tells of what joined within the last day. Remove takes the device's key off every computer the app reaches, takes the computer it runs on off the account, and turns `requireApproval` on. The name in the notice is what the device calls itself.

A server that nothing has proved yet counts too, but it could be made up, and name one of the user's own devices to have it removed. So the app tells only of devices there that its own computer doesn't know.

**The app tells of every new device that the user's own computer lists.** What another computer says only ever adds a notice, and never one of a device or computer that the user's own computer knows. While the user's own `plxd` is away, the app goes by what it said last. Before it has said anything, the app waits for it.

**A notice goes away by itself only** when the user's own computer has that device's own key removed and no computer lets it in anymore. That the computer it runs on was removed isn't enough. When the user removes a computer in the app, what only that one told of goes too. When the user's computer changes accounts, all of them go.

At most 20 are open on another computer's word, whether or not it still lists them. First come those the user's own computer reports, then those from computers the user added, then from ones that joined by themselves, and last from ones nothing has proved, with the newest last in each. The open one stays where it is until it's closed, and a newer one waits behind it, so a click can't land on another device. A notice takes no click for half a second after the app first shows it, after it first says that the device was removed, and after a click on the notice before it, as a second click could land on it unread. A device that comes and goes doesn't start that over. A system notification tells of a newer one that joined at once.

The app tells of a device by its key and of a computer by its host id, each apart. Remove takes a device's key, the computer it runs on, and any computer with that same id. For a computer, it also takes the devices that run on it, and a device with that same key when a trusted computer that the app reaches lets one in. When only one that's offline or that nothing has proved does, that device then gets a notice of its own, and Remove there takes it. A key that's only a computer's isn't removed as a device's, since that is for good and would keep its agents out after the user sets it up again (0115). When part of a removal fails, the notice says so and stays.

**A removal is done only where it was heard.** After Remove, the app asks every computer it reaches who it lets in. When one that let the device in is offline or refuses, the notice stays, without Remove. It names that computer and says that the device can still use it until it hears of the removal. The account's other computers that didn't confirm, such as one that has been off since the app started, are named once, with the removal: it's done here, they haven't confirmed it, and the device may still have access there. The app says that the device is removed, and nothing more about it, only when every computer on the account confirmed.

The app and the user's own `plxd` tell each computer that lets them in, once it's back. The notice goes once no computer it names lets the device in, or when the user closes it. It shows whenever a computer lets in a device that the user's own computer has removed, also when the user closed the notice that it joined, or removed it in another app. When the user closes this one, it stays closed until the app restarts. A computer with an older Parallax doesn't bring it up, as nothing joins there by itself. The app tells that one of the removal when it connects.

A device's proof can name any computer, so one could claim to be the app of a computer the user knows, and go unnoticed or have Remove take that computer instead. `plxd` therefore says a device runs on a computer only once that computer's own report, signed with its key, shows a proof that names the device.

The phone doesn't show the notice yet (PLX-2003).

## What an attacker can do

| Who | Can | Can't |
| --- | --- | --- |
| **The relay, taken over** | See which computers connect, hold messages back, hide a computer or a removal from the others, list a made-up computer, bring the codes back, and catch access tokens and proofs | Get into a computer. A caught token gets a waiting request, and a caught proof needs the key it names. It can't change a report, or read or change a connection, as each is pinned to H |
| **Its made-up computer** | Get what the user types into it, appear in the list, and say it removed something, which brings the codes back | Be used by agents, have its lists count, get a direct connection, or pass for a real computer |
| **Someone who takes over `parallax.codes` at Cloudflare** | All of the above, forge access tokens, and show a false sign-in page to someone who signs in meanwhile, which gives them that person's sign-in | Forge a proof |
| **Someone with the user's sign-in**, by password, open browser, or a link the user was talked into | **Sign in on their own device and get full access to every computer with `requireApproval` off.** The user's desktop app tells of it with Remove. That's news, not protection: the device has full access from the moment it joins, and the user can miss the notice, such as when the app wasn't open then. Also bring the codes back, with a computer of their own that stays silent | Get in with a new key after Remove, without an Allow, other than as below |
| **Someone with a stolen laptop** | Everything the laptop could, until it's removed, and on a computer that's offline until it hears of it | Get in with a new key after Remove, without an Allow, other than as below |
| **Someone who holds one of the user's own SSH hosts** | Be trusted as a computer the user added, with nothing asked, also with `requireApproval` on: its lists of devices and removals count on the others, and agents work across the two where `agentWork` is on | Get that by a sign-in alone. The user added the host in the desktop app |
| **A program on one of the user's computers** | What its user can, which includes the app's own key | Get a key of its own signed without a click on Allow in the browser |
| **Clerk itself, or someone who takes it over** | Get in as any user | |

The fourth row is what this decision costs, and 0091 chose against it. Until now, a stolen sign-in got a waiting request. T3, and Tailscale without device approval, make the same trade. Require approval is for the person who doesn't want it.

**Remove ends access. It doesn't undo what was done with it.** A device with full access can run commands on a computer, so whoever held it may have left a program or another key there.

**A removed device can still get back in** in one case. A computer wakes up, or a new server is set up, while none of the user's other computers is online to tell it of the removal, and whoever holds the removed device is still signed in and tries just then. With its old key it's put out as soon as one of the others connects. With a new key, which is on nobody's list, it stays until the user removes it, and until then it can do anything on that one computer. The app tells of it as it joins. A relay that was taken over could say the others are offline to widen that moment, but only together with whoever holds the device. What closes it for good is signing the device out of the account from another one, which Parallax can't do yet (PLX-743).

**A proof doesn't end.** It says whose key this is, not that its holder is still signed in. A device shows a fresh access token at each sign-in as well. A computer shows the others nothing like that, so one that proved itself stays trusted until the user removes it, even once it's signed out of the account. PLX-743 covers this too.

**Pinned computers and unproven lists are what we have over T3, and they must stay.** A relay that adds a made-up computer gets one entry in a list. If a later change ever takes that computer's word for anything, it gets every computer.

**Read-only stops a device, not a person with a shell** on a computer the user approved by code, as 0091 says (PLX-1400, PLX-1413). To shut out someone who holds a computer, remove the computer too, which Cut off everything in the Revoke dialog does (0115).

## Moving over

- **Nothing that works stops working.** Sessions, approvals, and pairings from before stay. Those let in by a proof stay in when Clerk changes its key, as `plxd` remembers the key it let in and doesn't look at the proof again.
- **Each app that was already signed in needs its proof once.** It shows Finish signing in, one Allow in the browser. The same button comes back if Clerk ever withdraws the key that signed the proof.
- **Update every computer.** While one with an older Parallax is online, nothing new joins by itself on the others, and each new device or computer takes a code. The app names the one to update.
- **A computer where nobody finishes signing in** goes on as today. Its app reaches what it reached, it lets in other devices by their proofs, and what it's trusted with elsewhere stays the same. It isn't trusted anywhere new, and a new computer asks it to finish signing in, or for a code.
- **Two Macs where one added the other with Allow alone, and the other never approved it.** After the update and Finish signing in on each, both trust each other with nothing else to click. If the first one has a read-only phone or Mac, it starts with `requireApproval` on. It then takes the second Mac's word for itself, and its own app may need one Allow on the second.

| Older | What happens |
| --- | --- |
| App or phone | It sends no proof, so a new one waits for an Allow. One that's in stays in |
| `plxd` | It ignores the proof and the report, and asks with codes. While it's online, the others ask with codes too. It hears of removals as before |
| Relay | Nothing changes for it |

`plxd` says `accountJoin` in its capabilities, and `requireApproval` in `host/settings` and `access/get` is absent on an older one. An older one doesn't sign the app's challenge over SSH either, so its server takes the setup code.

## Considered

- **Account trust as T3 has it**, with no proof. A relay that's taken over would get into every computer.
- **`openid` on "Parallax desktop"**, for one Allow. A person tricked into approving a device code would then have signed someone else's key.
- **A code from the user for each new computer, typed or compared**, as before. It's what Ryan decided against.
- **Copying who joined between computers.** Fewer checks, but a computer that's behind could then undo a removal.
- **An ID token that counts for a day.** A new server would ask every device to sign in again.
- **Letting a new device in when a computer doesn't answer.** One that's slow to answer may be the one that knows of a removal.

## Consequences

- One sign-in on each of a person's devices is all the setup there is. Codes remain for servers set up over SSH, browsers, Require approval, and older versions.
- The account's password now matters as much as the computers do. The [guide](../connect/guide.md) says so and points to Require approval.
- Clerk's dashboard has three switches this depends on: PKCE, the device grant, and the consent page, all on "Parallax Devices". The first two are checked before each release. The consent page can't be checked from outside.
- A new Clerk signing key has to ship in a release before Clerk signs with it.

Amended 2026-12-31 (PLX-1995). **What the desktop app shows changed, and none of the rules above did.**

- **One notice for everything that joined.** It lists each new device or computer by its whole name with the computer it joined, and each line has its own Remove, which asks first. It says each can use the user's computers, which holds for a computer added with `plx connect` too. A removal that a computer hasn't confirmed says so with a warning, and never with a check mark.
- **One Require approval switch.** Settings > Parallax Connect has one switch for this computer and every connected computer on the account. Each computer still keeps its own setting. When some have it on, the switch shows a mixed state and a click turns it on everywhere. It names the computers it couldn't change and the ones it can't read, and gives no reason for the setting being on, since the app can't know one. While the app is signed out and `plxd` is signed in, the switch is in Sharing & access.
- **Finish signing in is offered once**, above the list in Settings > Computers and on Parallax Connect, and not on each computer's card. A computer that waits on it reads "Not connected" and offers Use a code instead.
- **An Allow question says why it was asked** only when the computer that asked is known to have Require approval on.
