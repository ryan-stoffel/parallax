import { useCallback, useEffect, useSyncExternalStore } from "react";

import { msg } from "../i18n";
import type { GuestLink, GuestListResult } from "../protocol/generated/protocol";

/** Why a thread can't be shared while its computer's `hostedClient` is off. Shown with `t`. */
export const HOSTED_OFF = msg(
  "Parallax on the web is off on this thread's computer. Turn it on in that computer's settings to share threads.",
);

/** What Create link says when the thread already has a live link, which a new one would end. */
export const ALREADY_SHARED = msg(
  "This thread is already shared. Stop sharing to create a new link.",
);

/**
 * What a read-only web browser among a computer's devices says: a browser signs in, so the pairing
 * advice other devices get doesn't fit it (0108). Shown with `t`, with `paired`.
 */
export const HOSTED_READ_ONLY = msg(
  "{{paired}}. It reads threads and can't change anything. For full access, revoke it, then sign in from that browser again and allow it with full control.",
);

// Each computer's live guest links (0108), as `guest/list` answers them: no secret is in one. A
// plxd with `guestMessages` sends `guest.changed` when a guest opens a link or suggests a message
// (PLX-1626), and `useThreads` reads them again then. An older one says nothing, so while something
// on screen reads its links they're read again on a timer, often while one is live.

/** How often an older plxd with a live link is asked again, and one with none. */
const LIVE_MS = 5_000;
const IDLE_MS = 30_000;

/** A computer's links, and whether plxd has answered for them yet. */
export interface GuestLinks {
  links: readonly GuestLink[];
  read: boolean;
}

const unread: GuestLinks = { links: [], read: false };

interface Store {
  /** Replaced, never changed, so a watcher can compare it. */
  shown: GuestLinks;
  watchers: Set<() => void>;
  /** How many things keep the links current: the timer runs while there's one. */
  readers: number;
  timer?: ReturnType<typeof setTimeout>;
  /** Its plxd says when its links change, so they aren't read on a timer. */
  told?: boolean;
  /** How many reads were asked for, so an answer a newer read overtook isn't kept. */
  reads: number;
}

const stores = new Map<string, Store>();

function storeOf(hostId: string): Store {
  let store = stores.get(hostId);
  if (!store)
    stores.set(hostId, (store = { shown: unread, watchers: new Set(), readers: 0, reads: 0 }));
  return store;
}

/** Keeps `hostId`'s links as plxd just answered them, from a read or a change. */
export function setGuestLinks(hostId: string, { links }: GuestListResult): void {
  const store = storeOf(hostId);
  if (store.shown.read && JSON.stringify(store.shown.links) === JSON.stringify(links)) return;
  store.shown = { links, read: true };
  for (const watcher of store.watchers) watcher();
}

/** `hostId`'s links as last read, without asking. */
export const guestLinksOf = (hostId: string): GuestLinks => storeOf(hostId).shown;

/**
 * Reads `hostId`'s links now, and again later while anything on screen needs them current, unless
 * its plxd says when they change and this read worked.
 */
export async function readGuestLinks(hostId: string): Promise<void> {
  const store = storeOf(hostId);
  const read = ++store.reads;
  clearTimeout(store.timer);
  const answer = await window.parallax.request(hostId, "guest/list", {});
  if (read !== store.reads) return;
  if ("result" in answer) setGuestLinks(hostId, answer.result);
  if (store.readers && !(store.told && "result" in answer))
    store.timer = setTimeout(
      () => void readGuestLinks(hostId),
      store.shown.links.length ? LIVE_MS : IDLE_MS,
    );
}

/** Calls `watcher` when `hostId`'s links change. */
function watch(hostId: string, watcher: () => void): () => void {
  const { watchers } = storeOf(hostId);
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/** `watch`, keeping the links current: the first one starts the reads, and the last ends them. */
function watchRead(hostId: string, watcher: () => void): () => void {
  const store = storeOf(hostId);
  const stop = watch(hostId, watcher);
  if (++store.readers === 1) void readGuestLinks(hostId);
  return () => {
    stop();
    if (!--store.readers) clearTimeout(store.timer);
  };
}

const unwatched = () => () => {};

/**
 * `hostId`'s links as last read, even while it's away, if its plxd says when they change (`told`,
 * from `guestMessages`, or undefined while it isn't connected). They're read on each connection,
 * and the caller, `useThreads`, reads them again on `guest.changed`.
 */
export function useToldGuestLinks(hostId: string, told: boolean | undefined): GuestLinks {
  useEffect(() => {
    if (told === undefined) return;
    const store = storeOf(hostId);
    store.told = told;
    if (!told) return;
    // One of its readers, so a read that fails is tried again whatever is on screen.
    store.readers++;
    void readGuestLinks(hostId);
    return () => {
      if (!--store.readers) clearTimeout(store.timer);
    };
  }, [hostId, told]);
  return useSyncExternalStore(
    useCallback((watcher: () => void) => watch(hostId, watcher), [hostId]),
    () => {
      const store = storeOf(hostId);
      return store.told ? store.shown : unread;
    },
  );
}

/** By thread id: the messages a guest suggested that wait on the owner. Undefined until read. */
export type GuestMessages = Readonly<Record<string, readonly string[]>>;

/** The messages waiting in `links`. */
export const guestMessagesOf = ({ links, read }: GuestLinks): GuestMessages | undefined =>
  read
    ? Object.fromEntries(
        links.flatMap((link) =>
          link.suggestions?.length
            ? [[link.threadId, link.suggestions.map((s) => s.id)] as const]
            : [],
        ),
      )
    : undefined;

/**
 * The threads with a guest's message in `messages` that `seen` doesn't hold yet, and `seen` with
 * them in it, for a notification of each. A computer's first answer is never news: `seen` is
 * undefined until then.
 */
export function newGuestMessages(
  seen: ReadonlySet<string> | undefined,
  messages: GuestMessages,
): { seen: ReadonlySet<string>; threads: string[] } {
  const ids = new Set(Object.values(messages).flat());
  const threads = seen
    ? Object.keys(messages).filter((thread) => messages[thread]!.some((id) => !seen.has(id)))
    : [];
  return { seen: ids, threads };
}

/**
 * `hostId`'s live guest links, kept current while mounted, and whether they've been read. Not read
 * while `enabled` is false, as for a plxd without `guestLinks` or one that isn't connected.
 */
export function useGuestLinks(hostId: string, enabled: boolean): GuestLinks {
  // Stable between renders: a new one each render would unsubscribe, which ends the reads.
  const subscribe = useCallback(
    (watcher: () => void) => (enabled ? watchRead(hostId, watcher) : unwatched()),
    [hostId, enabled],
  );
  const shown = useSyncExternalStore(subscribe, () => storeOf(hostId).shown);
  return enabled ? shown : unread;
}

/** Thread `threadId`'s live guest link on `hostId`, kept current while mounted, or undefined. */
export function useGuestLink(
  hostId: string,
  threadId: string,
  enabled: boolean,
): GuestLink | undefined {
  return useGuestLinks(hostId, enabled).links.find((link) => link.threadId === threadId);
}
