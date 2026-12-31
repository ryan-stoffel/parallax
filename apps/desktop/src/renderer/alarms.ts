import { t } from "i18next";
import { useCallback, useEffect, useRef } from "react";

import type {
  AccountMove,
  ConnectNotice,
  ConnectionError,
  ConnectionState,
  Profile,
} from "../preload/bridge";
import type { AgentRun, InboxItem, RelayHost, Thread } from "../protocol/generated/protocol";
import { attentionOf, type Attention } from "./attention";
import { onConnectionShown, useShownConnections } from "./ConnectionStatus";
import { newGuestMessages } from "./guestLinks";
import type { Host } from "./hosts";
import { locale } from "./locale";
import { dismiss, notify, update, type Notice } from "./notifications";
import { finishSignIn, finishStep } from "./profile";
import { relayCapNotice } from "./relayCap";
import type { HostThreads } from "./Sidebar";
import { approvalsOf, asksOf, waitingOf } from "./threads";
import { clockOptions } from "./prefs";

// The app's notifications about things that happen away from the screen the user is on (PLX-507).
// Each hook watches one source and calls `notify`.

/**
 * A notification for each snoozed thread when its snooze ends, and at once for one that starts
 * needing the user while snoozed (0033). Its action opens the thread. The app sends them, so a
 * snooze that ends while the app is closed shows nothing: the thread is just back in the list.
 */
export function useSnoozeAlarms(
  hosts: HostThreads[],
  onOpen: (hostId: string, threadId: string) => void,
) {
  // Threads already notified for a snooze, by host, id, and snooze, so each fires once.
  const notified = useRef(new Set<string>());
  const open = useRef(onOpen);
  useEffect(() => {
    open.current = onOpen;
  });

  useEffect(() => {
    const timers: number[] = [];
    const now = Date.now();
    for (const { host, view } of hosts)
      for (const thread of view.state.threads) {
        if (!thread.snoozedUntil || thread.archived) continue;
        const until = Date.parse(thread.snoozedUntil);
        const key = `${host.id}/${thread.id}/${thread.snoozedUntil}`;
        // ponytail: a snooze past setTimeout's ~24-day limit isn't armed until a later change
        // runs this again; arm from a daily check if long snoozes matter.
        if (until <= now || until - now > 2 ** 31 - 1 || notified.current.has(key)) continue;
        const title = view.state.titles[thread.id] ?? t("Thread");
        const ring = (tone: "attention" | "info", body: string) => {
          notified.current.add(key);
          notify({
            key: `thread/${host.id}/${thread.id}`,
            tone,
            title,
            body,
            action: { label: t("Open thread"), run: () => open.current(host.id, thread.id) },
            system: true,
          });
        };
        const asks = asksOf(view.state, thread.id);
        if (attentionOf(thread, view.state.runs[thread.id], asks) === "needsYou")
          ring("attention", t("Needs you, so it woke early from its snooze."));
        else
          timers.push(
            window.setTimeout(() => ring("info", t("Back from its snooze.")), until - now),
          );
      }
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [hosts]);
}

/**
 * A notification for an orchestrator's new Needs you inbox item (0043). Its action opens the
 * orchestrator, whose orchestrator chat shows the item. Returns what each host's thread list calls
 * with the item (`useThreads`'s `onNeedsYou`).
 */
export function useNeedsYouAlarm(
  hosts: HostThreads[],
  onOpen: (hostId: string, orchestratorId: string) => void,
) {
  const latest = useRef({ hosts, onOpen });
  useEffect(() => {
    latest.current = { hosts, onOpen };
  });
  return useCallback((hostId: string, orchestratorId: string, item: InboxItem) => {
    const orchestrator = latest.current.hosts
      .find((h) => h.host.id === hostId)
      ?.view.state.orchestrators.find((p) => p.id === orchestratorId);
    notify({
      tone: "attention",
      title: orchestrator?.name ?? t("Orchestrator"),
      body: t("Needs you: {{text}}", { text: item.text }),
      action: {
        label: t("Open orchestrator"),
        run: () => latest.current.onOpen(hostId, orchestratorId),
      },
      system: true,
    });
  }, []);
}

/**
 * What a thread's notifications follow: its attention, Waiting and Monitoring included, or that
 * its run waits on a usage limit (`limited`).
 */
export type ThreadMark = Attention | "limited";

export function markOf(
  thread: Thread,
  run: AgentRun | undefined,
  asks: number,
  waiting: "monitoring" | "waiting" | undefined,
): ThreadMark {
  if (asks === 0 && run?.status === "waiting") return "limited";
  return attentionOf(thread, run, asks, waiting);
}

// The marks a thread is busy in: only a change from one of them finished or failed it, rather
// than, say, a pull request linked to a run that finished long ago. A turn that ends while the
// agent waits on background work or a watched pull request is still busy (PLX-1015).
const active: ThreadMark[] = ["working", "monitoring", "waiting", "needsYou", "limited"];

const clock = (at: string) => new Date(at).toLocaleTimeString(locale(), clockOptions());

/**
 * The notice for a thread whose mark changed from `before` to `now`, named `name`, if the change
 * is news: it finished or failed, started needing the user, or hit a usage limit. A thread
 * finishes once its agent waits on nothing, not when a turn ends.
 */
export function threadNotice(
  before: ThreadMark,
  now: ThreadMark,
  name: string,
  run: AgentRun | undefined,
): Pick<Notice, "tone" | "title" | "body"> | undefined {
  if (before === now) return undefined;
  if (now === "needsYou")
    return { tone: "attention", title: t("Thread needs your input"), body: name };
  if (now === "limited")
    return {
      tone: "info",
      title: t("Thread hit a usage limit"),
      body: run?.resumeAt
        ? t("{{name}}. Resumes at {{time}}.", { name, time: clock(run.resumeAt) })
        : name,
    };
  if (!active.includes(before)) return undefined;
  if (now === "done") return { tone: "success", title: t("Thread finished"), body: name };
  if (now === "failed")
    return {
      tone: "error",
      title: t("Thread failed"),
      body: run?.error ? t("{{name}}: {{error}}", { name, error: run.error }) : name,
    };
  return undefined;
}

/**
 * A notification when any host's thread finishes, fails, needs the user, or hits a usage limit,
 * with Open thread. A thread's state when it's first listed is never news, nor is any change
 * while its host's list loads. The threads `openKeys`
 * names (`hostId/threadId`), the ones on screen, are skipped while the window is focused, as are
 * snoozed and archived threads: the snooze alarm covers those.
 */
export function useThreadAlarms(
  hosts: HostThreads[],
  onOpen: (hostId: string, threadId: string) => void,
  openKeys: readonly string[],
) {
  const marks = useRef(new Map<string, ThreadMark>());
  const latest = useRef({ onOpen, openKeys });
  useEffect(() => {
    latest.current = { onOpen, openKeys };
  });

  useEffect(() => {
    const now = Date.now();
    for (const { host, view } of hosts) {
      // Mid-load, a thread's requests may not be in yet; its marks wait for the whole answer.
      if (view.loading) continue;
      for (const thread of view.state.threads) {
        const key = `${host.id}/${thread.id}`;
        const run = view.state.runs[thread.id];
        const mark = markOf(
          thread,
          run,
          // Not a guest's messages: `useGuestAlarms` says those, and answering one ends no turn.
          approvalsOf(view.state, thread.id),
          waitingOf(view.state, thread.id),
        );
        const before = marks.current.get(key);
        marks.current.set(key, mark);
        if (before === undefined || thread.archived) continue;
        if (thread.snoozedUntil && Date.parse(thread.snoozedUntil) > now) continue;
        if (latest.current.openKeys.includes(key) && document.hasFocus()) continue;
        const notice = threadNotice(before, mark, view.state.titles[thread.id] ?? t("Thread"), run);
        if (!notice) continue;
        notify({
          ...notice,
          key: `thread/${key}`,
          action: {
            label: t("Open thread"),
            run: () => latest.current.onOpen(host.id, thread.id),
          },
          system: true,
        });
      }
    }
  }, [hosts]);
}

/**
 * A notification when a thread's guest suggests a message (PLX-1626), with Open thread, until none
 * of the thread's wait. It names the thread and never says what the guest wrote. Skipped as
 * `useThreadAlarms` skips: for a thread on screen in a focused window, and a snoozed or archived
 * one, as `useSnoozeAlarms` covers the snoozed.
 */
export function useGuestAlarms(
  hosts: HostThreads[],
  onOpen: (hostId: string, threadId: string) => void,
  openKeys: readonly string[],
) {
  // Each computer's messages already told of, once it answered.
  const seen = useRef(new Map<string, ReadonlySet<string>>());
  const told = useRef(new Set<string>());
  const latest = useRef({ onOpen, openKeys });
  useEffect(() => {
    latest.current = { onOpen, openKeys };
  });

  useEffect(() => {
    for (const { host, view } of hosts) {
      const { guests, threads, titles } = view.state;
      if (!guests) continue;
      const news = newGuestMessages(seen.current.get(host.id), guests);
      seen.current.set(host.id, news.seen);
      for (const id of news.threads) {
        const thread = threads.find((each) => each.id === id);
        if (!thread || thread.archived) continue;
        if (thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()) continue;
        const name = `${host.id}/${id}`;
        if (latest.current.openKeys.includes(name) && document.hasFocus()) continue;
        told.current.add(name);
        notify({
          key: `guest/${name}`,
          tone: "attention",
          title: t("A guest suggested a message"),
          body: titles[id] ?? t("Thread"),
          action: { label: t("Open thread"), run: () => latest.current.onOpen(host.id, id) },
          system: true,
        });
      }
      for (const name of told.current)
        if (name.startsWith(`${host.id}/`) && !guests[name.slice(host.id.length + 1)]) {
          told.current.delete(name);
          dismiss(`guest/${name}`);
        }
    }
  }, [hosts]);
}

/**
 * A notification when a host that was connected drops (it reconnects by itself), when it comes
 * back, and when it stops retrying, with Retry. Connecting at launch is never news, and neither is
 * a restart for an update, unless it isn't back in time.
 */
export function useConnectionAlarms(hosts: Host[]) {
  const names = useRef(hosts);
  // Known here, so a host's drop waits out its grace, and a reconnect in time is no news.
  useShownConnections(hosts.map((h) => h.id));
  // Each host's last state. Main connects hosts before the window listens, so each host's
  // current state is read too, unless a change has come by then.
  const last = useRef(new Map<string, ConnectionState>());
  useEffect(() => {
    names.current = hosts;
    for (const { id } of hosts)
      if (!last.current.has(id))
        window.parallax.connectionState(id).then(
          (state) => void (last.current.has(id) || last.current.set(id, state)),
          // It rejects only for a host just removed.
          () => {},
        );
  }, [hosts]);
  useEffect(() => {
    // Hosts with a lost or failed notice up, which connecting replaces.
    const troubled = new Set<string>();
    // Computers Parallax Connect lists as offline, and those whose lost notice is up: it says
    // what the computer's card says, whichever of the two is learned first.
    const offline = new Set<string>();
    const lost = new Map<string, string>();
    const lostNotice = (hostId: string, name: string) =>
      ({
        key: `connection/${hostId}`,
        tone: "error",
        title: t("Lost connection to {{name}}", { name }),
        body: offline.has(hostId) ? notReachable(name) : t("Reconnecting…"),
      }) as const;
    const stopDevices = window.parallax.onDevices((devices) => {
      for (const { id, offline: gone } of devices) {
        if (!!gone === offline.has(id)) continue;
        if (gone) offline.add(id);
        else offline.delete(id);
        const name = lost.get(id);
        if (name) update(lostNotice(id, name));
      }
    });
    const stopShown = onConnectionShown((hostId, state) => {
      const before = last.current.get(hostId);
      last.current.set(hostId, state);
      const name = names.current.find((h) => h.id === hostId)?.name ?? t("a host");
      const key = `connection/${hostId}`;
      lost.delete(hostId);
      if (state.status === "connected") {
        if (troubled.delete(hostId))
          notify({ key, tone: "success", title: t("Reconnected to {{name}}", { name }) });
      } else if (state.status === "failed" && !state.retrying) {
        if (before?.status === "failed" && !before.retrying) return;
        // An account computer with no session here signs in, or waits for its code, which
        // Settings > Connections and its own prompts show, so it isn't an error (0091).
        if (state.error.reason === "refused" && hostId.startsWith("account:")) return;
        troubled.add(hostId);
        notify({
          key,
          tone: "error",
          title: t("Couldn't connect to {{name}}", { name }),
          body: failureText(state.error, name),
          action: { label: t("Retry"), run: () => void window.parallax.retry(hostId) },
        });
      } else if (!state.updating && (before?.status === "connected" || before?.updating)) {
        // A restart for an update isn't a drop, until it runs out of time.
        troubled.add(hostId);
        lost.set(hostId, name);
        notify(lostNotice(hostId, name));
      }
    });
    return () => {
      stopDevices();
      stopShown();
    };
  }, []);
}

/**
 * A notification when a host's plxd is too old for this app to load its lists (its `outdated`),
 * once until it's updated, and when it is. The sidebar stays quiet about it.
 */
export function useOutdatedAlarms(hosts: HostThreads[]) {
  const outdated = useRef(new Set<string>());
  useEffect(() => {
    for (const { host, view } of hosts) {
      const key = `outdated/${host.id}`;
      if (view.outdated && !outdated.current.has(host.id)) {
        outdated.current.add(host.id);
        notify({
          key,
          tone: "error",
          title: t("{{name}}'s plxd is out of date", { name: host.name }),
          body: t(
            "Its threads can't load. Update Parallax there, or run npx plx-cli setup on a Linux computer that runs only plxd.",
          ),
        });
      } else if (!view.outdated && !view.loading && outdated.current.delete(host.id)) {
        notify({
          key,
          tone: "success",
          title: t("{{name}}'s plxd is up to date", { name: host.name }),
        });
      }
    }
  }, [hosts]);
}

/**
 * A notification when main updated a computer's plxd to the app's version, and a sticky one,
 * with Retry, when it couldn't (PLX-700). Each host has one, which the next replaces.
 */
export function useHostUpdateAlarms(hosts: Host[]) {
  const names = useRef(hosts);
  useEffect(() => {
    names.current = hosts;
  }, [hosts]);
  useEffect(
    () =>
      window.parallax.onHostUpdate((event) => {
        const { hostId } = event;
        const name = names.current.find((h) => h.id === hostId)?.name ?? t("a computer");
        const key = `hostUpdate/${hostId}`;
        if (event.status === "updated")
          notify({ key, tone: "success", title: t("Updated plxd on {{name}}", { name }) });
        else
          notify({
            key,
            tone: "error",
            title: t("Couldn't update plxd on {{name}}", { name }),
            body: event.error,
            action: { label: t("Retry"), run: () => void window.parallax.retryHostUpdate(hostId) },
          });
      }),
    [],
  );
}

/**
 * Why a computer that isn't reachable might not be. From here, one that's asleep, offline, signed
 * out, or has Parallax Connect off all look the same, so its card and its toast name them all.
 */
export const notReachable = (name: string) =>
  t(
    "{{name}} may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
    { name },
  );

// Where a failed try at another computer stopped (PLX-1996), for the person: one plain sentence for
// why. The stage is in what Copy copies, not in the sentence.
export type Stop = NonNullable<ConnectionError["attempt"]>;

/**
 * Why a try at the computer `name` stopped, and what to do about it where there is something.
 * `message` is the error's own text, which is the best there is for a reason nobody named.
 */
export function stopText(stop: Stop, name: string, message?: string): string {
  switch (stop.reason) {
    case "signedOut":
      return t("You're signed out of Parallax. Sign in, then try again.");
    case "refused":
      return t("Parallax Connect didn't accept your sign-in. Sign out, then sign in again.");
    case "clock":
      return t("This computer's clock is wrong. Set its date and time, then try again.");
    case "rateLimited":
      return t("Too many requests this minute. Try again shortly.");
    case "dailyLimit":
      return t(
        "{{name}} reached its daily Parallax Connect limit. It connects again once the limit resets.",
        { name },
      );
    case "busy":
      return t("Too many connections to {{name}} are open. Close one, then try again.", { name });
    case "unreachable":
    case "timeout":
      // Before the other computer comes into it, the trouble is on this side.
      return stop.stage === "signIn" || stop.stage === "relay"
        ? t("This computer can't reach Parallax Connect. Check its internet connection.")
        : notReachable(name);
    case "offline":
    case "noAnswer":
      return notReachable(name);
    case "notFound":
      return t("{{name}} isn't on your account anymore. Sign in to Parallax there again.", {
        name,
      });
    case "wrongKey":
      return t("Another computer answered in place of {{name}}, so Parallax didn't connect.", {
        name,
      });
    case "notApproved":
      return t("{{name}} hasn't let this computer in yet.", { name });
    case "removed":
      return t("{{name}} removed this computer.", { name });
    case "incompatible":
      return t("{{name}} needs an update to work with this version of Parallax.", { name });
    case "failed":
      return message || t("Something went wrong while connecting to {{name}}.", { name });
  }
}

/** What a failed connection to `name` says: where its try stopped, or the error's own text. */
export const failureText = (error: ConnectionError, name: string) =>
  error.attempt ? stopText(error.attempt, name, error.message) : error.message;

/** What Copy puts on the clipboard, as `plxd dial` writes it: `<id> stopped at <stage>: <reason>`. */
export const stopCopy = (stop: Stop) => `${stop.id} stopped at ${stop.stage}: ${stop.reason}`;

/**
 * What each notice says, for people: what's wrong, and what still works (PLX-1351). Each is read
 * in the current language when it's used.
 */
export const CONNECT_NOTICE_TEXT: Record<ConnectNotice, { title: string; body: string }> = {
  relay: {
    get title() {
      return t("Can't reach Parallax Connect");
    },
    get body() {
      return t(
        "Computers on this network keep working. The rest reconnect when Parallax Connect is back.",
      );
    },
  },
  clerk: {
    get title() {
      return t("Can't reach Clerk sign-in");
    },
    get body() {
      return t(
        "Computers on this network keep working. New Parallax Connect connections and sign-ins wait until it's back.",
      );
    },
  },
  notListed: {
    get title() {
      return t("This computer isn't on your account");
    },
    get body() {
      return t(
        "Parallax Connect doesn't list it. If you didn't remove it, set it up again so your devices can reach it.",
      );
    },
  },
};

/** Registers this computer again, the one click `notListed` offers, and says why it couldn't. */
export async function setUpAgain() {
  const failed = await window.parallax.registerRelay();
  if (failed) notify({ tone: "error", title: t("Couldn't set up this computer"), body: failed });
}

/** Says what's wrong with Parallax Connect while it lasts, and offers `notListed`'s one click. */
export function useConnectNotices() {
  useEffect(
    () =>
      window.parallax.onConnectNotice((notice) => {
        if (!notice) return dismiss("connect");
        notify({
          key: "connect",
          tone: "error",
          ...CONNECT_NOTICE_TEXT[notice],
          ...(notice === "notListed" && { action: { label: t("Set up again"), run: setUpAgain } }),
        });
      }),
    [],
  );
}

/**
 * What the move of the user's computers to their production account says (PLX-1465): a sign-in
 * first, then which computers moved, are moving, and wait for the next try, and once none are
 * left, that the user's other devices sign in again.
 */
export function accountMoveNotice(move: AccountMove): Notice & { key: string } {
  const key = "accountMove";
  if (!move.signedIn)
    return {
      key,
      tone: "attention",
      title: t("Move your computers"),
      body: t(
        "Parallax accounts moved. Sign in once, and Parallax moves your computers. They keep working until then.",
      ),
      action: { label: t("Sign in"), run: () => void window.parallax.signIn(false) },
    };
  const list = new Intl.ListFormat(locale(), { type: "conjunction" });
  const names = (each: string[]) => ({ names: list.format(each) });
  const moved = move.moved.length ? [t("Moved: {{names}}.", names(move.moved))] : [];
  if (move.done)
    return {
      key,
      tone: "success",
      title: t("Your computers moved"),
      body: [...moved, t("Sign in again on your phone and your other devices.")].join(" "),
    };
  const total = move.moved.length + move.moving.length + move.waiting.length;
  return {
    key,
    tone: "info",
    sticky: true,
    title: t("Moving your computers"),
    body: [
      ...moved,
      ...(move.moving.length ? [t("Moving: {{names}}.", names(move.moving))] : []),
      ...(move.waiting.length
        ? [
            t(
              "Waiting: {{names}}. Each moves the next time Parallax reaches it.",
              names(move.waiting),
            ),
          ]
        : []),
    ].join(" "),
    ...(move.moving.length && {
      progress: { percent: Math.round((100 * move.moved.length) / total) },
    }),
  };
}

/** Shows the move to production while it lasts, and closes it on sign-out (PLX-1465). */
export function useAccountMoveNotices() {
  useEffect(() => {
    const stopMove = window.parallax.onAccountMove((move) =>
      move ? notify(accountMoveNotice(move)) : dismiss("accountMove"),
    );
    const stopProfile = window.parallax.onProfile((profile) => {
      if (!profile) dismiss("accountMove");
    });
    return () => {
      stopMove();
      stopProfile();
    };
  }, []);
}

/**
 * Offers the step an `unfinished` sign-in has left (0116), once there's another computer it's for.
 * Not while `covered`, when the page that's open offers it itself: it closes there, and comes back
 * after unless the user closed it.
 */
export function useFinishSignInNotice(covered = false) {
  const now = useRef({ unfinished: false, others: false, covered, shown: false, closed: false });
  const follow = useCallback(() => {
    const s = now.current;
    const due = s.unfinished && s.others;
    if (!due) s.closed = false;
    const show = due && !s.covered && !s.closed;
    if (s.shown === show) return;
    s.shown = show;
    if (!show) return dismiss("finishSignIn");
    notify({
      key: "finishSignIn",
      tone: "attention",
      title: t("Finish signing in"),
      body: finishStep(),
      action: { label: t("Finish signing in"), run: () => void finishSignIn() },
      onClose: () => {
        s.closed = true;
        s.shown = false;
      },
    });
  }, []);
  useEffect(() => {
    now.current.covered = covered;
    follow();
  }, [covered, follow]);
  useEffect(() => {
    const stopProfile = window.parallax.onProfile((profile) => {
      now.current.unfinished = !!profile?.unfinished;
      follow();
    });
    const stopDevices = window.parallax.onDevices((devices) => {
      now.current.others = devices.some((d) => d.enabled && d.id.startsWith("account:"));
      follow();
    });
    return () => {
      stopProfile();
      stopDevices();
    };
  }, [follow]);
}

/** What to say about `host`'s traffic through Parallax Relay today, if anything. */
export const relayCapOf = (host: RelayHost) =>
  relayCapNotice(host.name, host.usage, (at) =>
    new Date(at).toLocaleTimeString(locale(), clockOptions()),
  );

/**
 * A notice when a computer on the account passes 80% of its relay's daily cap, another when it
 * reaches it, and none once it resets (PLX-1357). A notice the user closed stays closed until the
 * next of those, while one still shown follows the count.
 */
export function useRelayCapNotices() {
  useEffect(() => {
    const reached = new Map<string, boolean>();
    return window.parallax.onRelayUsage((hosts) => {
      const near = new Set<string>();
      for (const host of hosts) {
        const cap = relayCapOf(host);
        if (!cap) continue;
        near.add(host.hostId);
        const notice = {
          key: `relayCap:${host.hostId}`,
          tone: cap.reached ? "error" : "info",
          sticky: true,
          title: cap.title,
          body: cap.body,
        } as const;
        if (reached.get(host.hostId) === cap.reached) update(notice);
        else notify(notice);
        reached.set(host.hostId, cap.reached);
      }
      for (const hostId of reached.keys())
        if (!near.has(hostId)) {
          reached.delete(hostId);
          dismiss(`relayCap:${hostId}`);
        }
    });
  }, []);
}

/**
 * A notification when the user signs in to or out of their Parallax account (0067). `welcoming`,
 * while first run is open, leaves out the sign-in, which its own card says.
 */
export function useAccountAlarms(welcoming = false) {
  const quiet = useRef(welcoming);
  useEffect(() => void (quiet.current = welcoming), [welcoming]);
  useEffect(() => {
    let last: Profile | null | undefined;
    return window.parallax.onProfile((profile) => {
      const before = last;
      last = profile;
      if (before === undefined) {
        // Signed out at launch because accounts moved to another Clerk instance (PLX-1049).
        if (!profile)
          void window.parallax.accountMoved().then(
            (moved) =>
              moved &&
              notify({
                key: "account",
                tone: "info",
                title: t("Sign in to Parallax again"),
                body: t(
                  "Parallax accounts moved. Sign in again, then set up each of your computers again.",
                ),
              }),
          );
        return;
      }
      if (profile && !before) {
        if (quiet.current) return;
        notify({
          key: "account",
          tone: "success",
          title: t("Signed in to Parallax"),
          // A notification is plain text, so it names the account without its email (PLX-1067).
          ...(profile.name && { body: t("As {{name}}.", { name: profile.name }) }),
        });
      } else if (!profile && before)
        notify({ key: "account", tone: "info", title: t("Signed out of Parallax") });
    });
  }, []);
}
