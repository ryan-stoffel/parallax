import { t } from "i18next";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { RpcError } from "../preload/bridge";
import type {
  PrActParams,
  PrDiffResult,
  PrFailureLogResult,
  PrGuideResult,
  PrStatusResult,
  PrWrite,
  ProvidersListResult,
  PullRequest,
  ThreadNaming,
} from "../protocol/generated/protocol";
import { useConnectedNow, useShownConnection } from "./ConnectionStatus";
import { describeError } from "./errors";
import { icons } from "./icons";
import { newThreadPrefs, type NewThreadPrefs } from "./prefs";
import { listedProviders } from "./providers";
import type { PrActExtra, PrActionMore } from "./pr/model";
import { ago, lookOf, PrRow } from "./pr/parts";
import { menuItem } from "./ui";

export { lookOf } from "./pr/parts";
export { PullRequestView } from "./pr/PullRequestView";

/** A linked pull request as last read: GitHub's view of it, when, and why a read or action failed. */
export interface Linked {
  pr?: PullRequest;
  at?: string;
  error?: RpcError;
}

/**
 * Merged pull requests as last read, by URL, kept while the app runs. Merged is final, so a
 * sidebar row, a thread that opens, and the Pull requests page's first load don't read one again.
 */
export const mergedReads = new Map<string, Linked>();

/**
 * Whether what a list shows of `linked` is final: it's merged, its checks are done, and its last
 * read worked.
 */
export const settled = (linked?: Linked) =>
  linked?.pr?.state === "merged" &&
  !linked.error &&
  linked.pr.checks.every((c) => c.state !== "pending");

/** `pr` as read just now, kept if it's merged. */
function keep(url: string, pr: PullRequest): Linked {
  const linked = { pr, at: new Date().toISOString() };
  if (pr.state === "merged") mergedReads.set(url, linked);
  return linked;
}

/** Reads `url` through `runId`, a run that links it. */
export async function readPr(hostId: string, runId: string, url: string): Promise<Linked> {
  const answer = await window.parallax.request(hostId, "pr/view", { runId, url });
  return "error" in answer ? { error: answer.error } : keep(url, answer.result);
}

/**
 * How many pull requests the sidebar's rows, the open thread, and the Pull requests page read at once
 * on a computer: half the requests plxd answers at a time on one connection, so the app's others,
 * such as the next thread's transcript, don't wait.
 */
const READS_AT_ONCE = 16;
const turns = new Map<string, { free: number; first: (() => void)[]; rest: (() => void)[] }>();

/**
 * Runs `read`, one of those, when `hostId` has a place for it, in the order asked. The open
 * thread's go `first`, ahead of the rest.
 */
export async function inTurn(
  hostId: string,
  read: () => Promise<void>,
  first = false,
): Promise<void> {
  const host = turns.get(hostId) ?? { free: READS_AT_ONCE, first: [], rest: [] };
  turns.set(hostId, host);
  if (host.free) host.free--;
  else await new Promise<void>((go) => (first ? host.first : host.rest).push(go));
  try {
    await read();
  } finally {
    // The next one waiting takes its place, however the read ended.
    const next = host.first.shift() ?? host.rest.shift();
    if (next) next();
    else host.free++;
  }
}

/**
 * The look of a thread's linked pull requests, as the sidebar and the thread's bar show them: that of the most common state among those read,
 * and the newest linked one on a tie.
 */
export function majorityLook(prs: PullRequests) {
  const read = prs.urls.flatMap((url) => prs.get(url)?.pr ?? []);
  let best: (typeof read)[number] | undefined;
  let top = 0;
  for (const pr of read) {
    const n = read.filter((p) => p.state === pr.state).length;
    if (n >= top) [best, top] = [pr, n];
  }
  return lookOf(best);
}

/** A thread's linked pull requests (PLX-318), as `usePullRequests` keeps them. */
export interface PullRequests {
  /** Their URLs, oldest first. */
  urls: readonly string[];
  get: (url: string) => Linked | undefined;
  /** Reads one again, at once. */
  refresh: (url: string) => Promise<void>;
  /** Whether one's first read still waits its turn, so `refresh` would be sooner. */
  waits: (url: string) => boolean;
  /**
   * Runs `action` on one, keeping what GitHub has after it. Resolves to its error, if it failed.
   * `extra` and PLX-1151's actions go only to a plxd with `prActions` (`actions`).
   */
  act: (url: string, action: PrActionMore, extra?: PrActExtra) => Promise<RpcError | undefined>;
  /**
   * Reads one's unified diff, on a plxd with `prDiff` (PLX-328); absent on an older one. Given the
   * head and base it shows, plxd may answer with a diff it keeps. Without them, GitHub does.
   */
  diff?: (
    url: string,
    headSha?: string,
    baseBranch?: string,
  ) => Promise<{ result?: PrDiffResult; error?: string }>;
  /** Reads `pr/status`: required checks, why it can't merge, unresolved threads. Needs `prWatch`. */
  status?: (url: string) => Promise<{ result?: PrStatusResult; error?: RpcError }>;
  /** Reads `pr/failureLog`: failed checks' error lines, of the check named `check`. Needs `prWatch`. */
  failureLog?: (
    url: string,
    check?: string,
  ) => Promise<{ result?: PrFailureLogResult; error?: RpcError }>;
  /** Comments, reviews, or replies to or resolves a thread, through `pr/write`. Needs `prWatch`. */
  write?: (url: string, write: PrWrite) => Promise<RpcError | undefined>;
  /** Whether plxd takes PLX-1151's actions (`prActions`): re-run, update and delete branch, a method. */
  actions?: boolean;
  /**
   * Reads `pr/guide` at head `headSha`, which starts one in the background when plxd has none
   * for it, or a new one with `regenerate` (0095). Needs `prGuide`.
   */
  guide?: (
    url: string,
    headSha: string,
    regenerate?: boolean,
  ) => Promise<{ result?: PrGuideResult; error?: RpcError }>;
}

/**
 * Reads each of a run's linked pull requests with `pr/view`, newest first and in turn (`inTurn`),
 * again whenever the list changes or the computer reconnects, and acts on them with `pr/act`. A
 * merged one comes from `mergedReads` once any read has it, until its thread opens if it isn't
 * `settled`, and `PullRequestView` reads it again.
 * With `diffs`, reads one's diff with `pr/diff` on demand. On a plxd with `prWatch` it also reads
 * `pr/status` and `pr/failureLog` and writes `pr/write` on demand. Reads are kept by run and URL,
 * so a late answer for another thread lands under that thread. An open one is read again every
 * `POLL_MS`, every `RUNNING_POLL_MS` while its checks run, and when the window regains focus, so
 * its checks, comments, and state follow GitHub's. With `poll` false (the sidebar's rows) there's none of that.
 */
export function usePullRequests(
  hostId: string,
  runId: string | undefined,
  urls: readonly string[],
  diffs = false,
  poll = true,
): PullRequests {
  const [read, setRead] = useState<Readonly<Record<string, Linked>>>({});
  const connectedNow = useConnectedNow(hostId);
  const connection = useShownConnection(hostId);
  const capabilities = connection?.status === "connected" ? connection.capabilities : undefined;
  const watch = !!capabilities && "prWatch" in capabilities;
  const actions = !!capabilities && "prActions" in capabilities;
  const guides = !!capabilities && "prGuide" in capabilities;
  const put = useCallback(
    (url: string, next: (prev?: Linked) => Linked) =>
      setRead((all) => ({
        ...all,
        [`${runId} ${url}`]: next(all[`${runId} ${url}`] ?? mergedReads.get(url)),
      })),
    [runId],
  );
  // Those whose first read waits its turn.
  const waiting = useRef(new Set<string>());
  const waits = useCallback((url: string) => waiting.current.has(url), []);
  const refresh = useCallback(
    async (url: string) => {
      if (!runId) return;
      waiting.current.delete(url);
      const sent = new Date().toISOString();
      const next = await readPr(hostId, runId, url);
      put(url, (prev) => {
        // A read kept after this one was sent, such as a merge's answer, is newer than this one.
        if (prev?.at && prev.at > sent) return prev;
        return next.error ? { ...prev, ...next } : next;
      });
    },
    [hostId, runId, put],
  );
  // Kept across renders, so a tab's read isn't restarted by every App render.
  const diff = useCallback(
    async (url: string, headSha?: string, baseBranch?: string) => {
      const answer = await window.parallax.request(hostId, "pr/diff", {
        runId: runId!,
        url,
        headSha,
        baseBranch,
      });
      return "error" in answer ? { error: describeError(answer.error) } : { result: answer.result };
    },
    [hostId, runId],
  );
  const status = useCallback(
    async (url: string) => {
      const answer = await window.parallax.request(hostId, "pr/status", { runId: runId!, url });
      return "error" in answer ? { error: answer.error } : { result: answer.result };
    },
    [hostId, runId],
  );
  const failureLog = useCallback(
    async (url: string, check?: string) => {
      const answer = await window.parallax.request(hostId, "pr/failureLog", { url, check });
      return "error" in answer ? { error: answer.error } : { result: answer.result };
    },
    [hostId],
  );
  const write = useCallback(
    async (url: string, w: PrWrite) => {
      const answer = await window.parallax.request(hostId, "pr/write", { url, write: w });
      return "error" in answer ? answer.error : undefined;
    },
    [hostId],
  );
  const guide = useCallback(
    async (url: string, headSha: string, regenerate?: boolean) => {
      const answer = await window.parallax.request(hostId, "pr/guide", {
        url,
        headSha,
        model: guideModel(newThreadPrefs.get(), listedProviders(hostId)),
        regenerate,
      });
      return "error" in answer ? { error: answer.error } : { result: answer.result };
    },
    [hostId],
  );
  // What a merged one was last read as here, which has the error of a failed read, or anywhere.
  const get = (url: string): Linked | undefined => {
    const own = read[`${runId} ${url}`];
    return own?.pr?.state === "merged" ? own : (mergedReads.get(url) ?? own);
  };
  const latest = useRef(get);
  latest.current = get;
  const key = urls.join("\n");
  // A layout effect, so an open PullRequestView's own effect finds what `waits`.
  useLayoutEffect(() => {
    if (!connectedNow || !key) return;
    const due = new Set(
      key
        .split("\n")
        .reverse()
        .filter((url) => (poll ? !settled(latest.current(url)) : !mergedReads.has(url))),
    );
    waiting.current = due;
    // By its turn, one may have been read, or the thread, its list, or the connection changed.
    const readDue = (url: string) => async () => {
      if (due.has(url)) await refresh(url);
    };
    for (const url of due) void inTurn(hostId, readDue(url), poll);
    return () => due.clear();
  }, [key, refresh, connectedNow, poll, hostId]);
  // A merged or closed one won't change much, so only the rest are polled, sooner while checks run.
  const live = urls.filter((url) => !["merged", "closed"].includes(get(url)?.pr?.state ?? ""));
  // Any check, since one failed check makes the rolled-up state failed while others still run. One
  // running longer than STUCK_MS, or still queued, waits for POLL_MS, so a stuck check doesn't
  // spend gh's quota every RUNNING_POLL_MS.
  const running = (url: string) =>
    !!read[`${runId} ${url}`]?.pr?.checks.some(
      (c) =>
        c.state === "pending" && !!c.startedAt && Date.now() - Date.parse(c.startedAt) < STUCK_MS,
    );
  const fast = live.filter(running).join("\n");
  const slow = live.filter((url) => !running(url)).join("\n");
  // A read can take minutes (plxd's gh timeout), so a poll skips one whose last read hasn't settled.
  const polling = useRef(new Set<string>());
  const readAgain = useCallback(
    (list: string) => {
      for (const url of list ? list.split("\n") : []) {
        if (polling.current.has(url)) continue;
        polling.current.add(url);
        void inTurn(hostId, () => refresh(url), true).finally(() => polling.current.delete(url));
      }
    },
    [refresh, hostId],
  );
  useEffect(() => {
    if (!fast || !poll || !connectedNow) return;
    const timer = setInterval(() => readAgain(fast), RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [fast, poll, connectedNow, readAgain]);
  useEffect(() => {
    if (!slow || !poll || !connectedNow) return;
    const timer = setInterval(() => readAgain(slow), POLL_MS);
    return () => clearInterval(timer);
  }, [slow, poll, connectedNow, readAgain]);
  // Focus reads again only the ones not read within RUNNING_POLL_MS, as of the focus.
  const all = live.join("\n");
  useEffect(() => {
    if (!poll || !connectedNow) return;
    const stale = (url: string) => {
      const at = latest.current(url)?.at;
      return !at || Date.now() - Date.parse(at) >= RUNNING_POLL_MS;
    };
    const focus = () => readAgain(all.split("\n").filter(stale).join("\n"));
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [all, poll, connectedNow, readAgain]);
  return {
    urls,
    get,
    refresh,
    waits,
    act: async (url, action, extra) => {
      if (!runId) return;
      // PLX-1151's actions and params aren't in this protocol yet; only a plxd with them gets them.
      const params = { runId, url, action, ...(actions ? extra : {}) } as PrActParams;
      const answer = await window.parallax.request(hostId, "pr/act", params);
      if ("error" in answer) return answer.error;
      const acted = keep(url, answer.result);
      put(url, () => acted);
    },
    diff: diffs && runId ? diff : undefined,
    status: watch && runId ? status : undefined,
    failureLog: watch ? failureLog : undefined,
    write: watch ? write : undefined,
    actions,
    guide: guides && diffs ? guide : undefined,
  };
}

/**
 * The model that writes a pull request's guide (0095): the user's default at its effort, or the
 * naming model at its effort when there's no default or the default's instance can't make the
 * hidden call, which only Claude Code and Codex instances can. An instance `providers` doesn't
 * list yet keeps the default.
 */
export function guideModel(
  prefs: Pick<NewThreadPrefs, "model" | "effort" | "naming" | "namingEffort">,
  providers?: ProvidersListResult,
): ThreadNaming {
  const kind = providers?.providers.find((p) => p.instance.id === prefs.model?.provider)?.instance
    .kind;
  const namer = !providers || kind === "claude" || kind === "codex";
  return prefs.model && namer
    ? { backend: prefs.model.provider, model: prefs.model.id, effort: prefs.effort }
    : { backend: prefs.naming.provider, model: prefs.naming.id, effort: prefs.namingEffort };
}

/** How often an open linked pull request is read again. */
export const POLL_MS = 60_000;
/** How often one is read again while its checks run. */
export const RUNNING_POLL_MS = 15_000;
/** How long a check runs before it counts as stuck and its pull request is read every POLL_MS. */
export const STUCK_MS = 30 * 60_000;

/** Which of `urls`, a thread's linked pull requests, `href` goes to, on any of its tabs. */
export const linkedPr = (href: string, urls: readonly string[]) => {
  const pr = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.exec(href)?.[0].toLowerCase();
  return pr ? urls.find((url) => url.toLowerCase() === pr) : undefined;
};

/**
 * The side panel's Pull requests view: the thread's linked pull requests, newest first, each a
 * PrRow opening its own view, over a footer counting the open and linked ones and when they were
 * read.
 */
export function PullRequestList({
  prs,
  onOpen,
}: {
  prs: PullRequests;
  onOpen: (url: string) => void;
}) {
  const read = prs.urls.map((url) => prs.get(url));
  const open = read.filter((r) => r?.pr?.state === "open").length;
  // The oldest read, since the list is only as current as it. A settled one stays current.
  const now = new Date().toISOString();
  const synced = read.every((r) => r?.at)
    ? read.map((r) => (settled(r) ? now : r!.at!)).sort()[0]
    : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ul aria-label={t("Pull requests")} className="min-h-0 flex-1 overflow-y-auto p-2">
        {[...prs.urls].reverse().map((url) => {
          const { pr, error } = prs.get(url) ?? {};
          return (
            <li key={url}>
              <PrRow url={url} pr={pr} error={error} onOpen={() => onOpen(url)} />
            </li>
          );
        })}
      </ul>
      <p className="border-t border-border px-4 py-2.5 text-meta text-faint-foreground">
        {t("{{open}} open · {{linked}} linked · {{sync}}", {
          open,
          linked: prs.urls.length,
          sync: synced ? t("synced {{ago}}", { ago: ago(synced) }) : t("syncing…"),
        })}
      </p>
    </div>
  );
}

/** How many linked pull requests Thread details shows, and how many after Show more. */
const SHOWN = 3;
const EXPANDED = 10;

/**
 * Thread details' list of a thread's linked pull requests, newest first, each a PrRow opening its
 * view. Past the newest `SHOWN`, they wait behind Show N more, which shows up to `EXPANDED`, and
 * past those View all opens the Pull requests view through `onOpen()` (PLX-1086).
 */
export function LinkedPullRequests({
  prs,
  onOpen,
}: {
  prs: PullRequests;
  /** Opens `url`'s view, or without one the Pull requests view. */
  onOpen: (url?: string) => void;
}) {
  const [all, setAll] = useState(false);
  const newest = [...prs.urls].reverse();
  const shown = newest.slice(0, all ? EXPANDED : SHOWN);
  const more = Math.min(newest.length, EXPANDED) - SHOWN;
  if (!newest.length) return null;
  return (
    <>
      <ul aria-label={t("Linked pull requests")} className="flex flex-col gap-px">
        {shown.map((url) => {
          const { pr, error } = prs.get(url) ?? {};
          return (
            <li key={url}>
              <PrRow url={url} pr={pr} error={error} onOpen={() => onOpen(url)} />
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className={`${menuItem} text-faint-foreground hover:text-foreground`}
        >
          <icons.add aria-hidden className={`transition-transform ${all ? "rotate-45" : ""}`} />
          {all ? t("Show less") : t("Show {{count}} more", { count: more })}
        </button>
      )}
      {all && newest.length > EXPANDED && (
        <button
          type="button"
          onClick={() => onOpen()}
          className={`${menuItem} text-faint-foreground hover:text-foreground`}
        >
          <icons.external aria-hidden />
          {t("View all {{count}}", { count: newest.length })}
        </button>
      )}
    </>
  );
}
