import { t } from "i18next";
import { createHash, createPublicKey, verify } from "node:crypto";

import type { Carried, DeviceIcon, KeyStanding, Outage } from "../preload/bridge";
import type { ConnectPause } from "../protocol/connectPause";
import type {
  AccessState,
  RelayHost,
  RelayHostsResult,
  RemoteSessionsResult,
  SignedChallenge,
} from "../protocol/generated/protocol";
import {
  exceptOwn,
  isRemoved,
  joinRemovals,
  onlyRemoved,
  removalsOf,
  stillListed,
  type Removals,
  withinReach,
} from "../preload/hostRemovals";
import { inOrder, isRelay, routeList, routesAhead, type RouteChoices } from "../preload/routeList";
import { isDeviceIcon } from "./connect";
import { isRoute } from "./settings";

// Parallax Connect over the relay (0091), the parts in main that need no Electron: what
// settings.json keeps of each computer on the account, the routes a dial tries and when it moves
// off the relay, the typed-code limit, and the lists copied between hosts. hosts.ts runs them.

/** A computer on the signed-in account, as `settings.json` keeps it, listed while it's offline. */
export type SavedAccount = {
  /** Its relay id: the JWK thumbprint of its host key, which `plxd dial --account` pins. */
  hostId: string;
  /** Its plxd's `deviceName`, else the name it registered with the relay. */
  name: string;
  /** Its direct routes as it last reported them, LAN first, then Tailscale. Never the relay. */
  routes: string[];
  /** Direct addresses the user added, kept whatever it reports. */
  addedRoutes?: string[];
  /** The user's order of all its routes, the relay included, once they move one. */
  routeOrder?: string[];
  /** Routes it reports that the user removed in this app, which it never tries. */
  hiddenRoutes?: string[];
  icon?: DeviceIcon;
  /** Turned off in this app: listed, with no connection. */
  off?: true;
  /** From before Remove left the account (PLX-1312): discovery finishes removing it. */
  removed?: true;
  /** When a typed setup code ran against it, in ms since the epoch, within the last hour. */
  pairRuns?: number[];
};

/** An account computer's host id in the app. */
export const accountId = (hostId: string) => `account:${hostId}`;

/** The relay id in an `account:` host id, else undefined. */
export const relayIdOf = (id: string): string | undefined =>
  id.startsWith("account:") ? id.slice("account:".length) : undefined;

/** A relay id: a base64url SHA-256, as plxd's `is_host_id` takes. */
export const isRelayId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

/** Whether `signed` is `challenge` signed by the key that relay id `hostId` names (`relay/id`). */
export function signsAs(
  hostId: string,
  challenge: string,
  { x, y, signature }: SignedChallenge,
): boolean {
  const key = { crv: "P-256", kty: "EC", x, y };
  // The members in this order are what a JWK thumbprint hashes (RFC 7638).
  if (createHash("sha256").update(JSON.stringify(key)).digest("base64url") !== hostId) return false;
  try {
    return verify(
      "sha256",
      Buffer.from(`parallax-relay-id\n${challenge}`),
      { key: createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
  } catch {
    return false;
  }
}

/**
 * A Clerk token's user id, its JWT's `sub`, read without checking the signature: main got the
 * token from Clerk itself, and only passes the id to a plxd it trusts (`relay/sign`). Undefined
 * for anything that isn't a JWT with one.
 */
export const tokenSubject = (token: string) => claim(token, "sub");

/** A Clerk token's instance, its JWT's `iss`, read as [`tokenSubject`] reads `sub` (PLX-1465). */
export const tokenIssuer = (token: string) => claim(token, "iss");

/** A string in a JWT's payload, or of its header with a `.` before it, unchecked as above. */
function claim(token: string, name: string): string | undefined {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
    ) as Record<string, unknown>;
    const value = payload[name];
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Routes worth keeping from a host's answer: direct ones `plxd dial` takes, in its order. */
export const directRoutes = (routes: unknown): string[] =>
  Array.isArray(routes)
    ? [...new Set(routes.filter((r): r is string => isRoute(r) && !r.startsWith("relay:")))]
    : [];

/** Checks `settings.json`'s `accounts`. Throws for people when an entry isn't one. */
export function checkAccounts(accounts: unknown, ids: Set<string>): void {
  if (!Array.isArray(accounts)) throw new Error(t("`accounts` isn't a list"));
  for (const entry of accounts as unknown[]) {
    const {
      hostId,
      name,
      routes,
      addedRoutes,
      routeOrder,
      hiddenRoutes,
      icon,
      off,
      removed,
      pairRuns,
    } = (entry ?? {}) as Record<string, unknown>;
    const where = t("account computer {{entry}}", { entry: JSON.stringify(entry) });
    if (!isRelayId(hostId) || ids.has(accountId(hostId)))
      throw new Error(t("{{where}} has a bad id", { where }));
    ids.add(accountId(hostId));
    if (typeof name !== "string" || !Array.isArray(routes) || !routes.every(isRoute))
      throw new Error(t("{{where}} needs a name and routes", { where }));
    if (
      addedRoutes !== undefined &&
      !(Array.isArray(addedRoutes) && addedRoutes.every((r) => isRoute(r) && !isRelay(r)))
    )
      throw new Error(t("{{where}} has bad addedRoutes", { where }));
    if (routeOrder !== undefined && !(Array.isArray(routeOrder) && routeOrder.every(isRoute)))
      throw new Error(t("{{where}} has a bad routeOrder", { where }));
    if (
      hiddenRoutes !== undefined &&
      !(Array.isArray(hiddenRoutes) && hiddenRoutes.every((r) => isRoute(r) && !isRelay(r)))
    )
      throw new Error(t("{{where}} has bad hiddenRoutes", { where }));
    if (icon !== undefined && !isDeviceIcon(icon))
      throw new Error(t("{{where}} has a bad icon", { where }));
    if ((off !== undefined && off !== true) || (removed !== undefined && removed !== true))
      throw new Error(t("{{where}} has a bad off or removed", { where }));
    if (
      pairRuns !== undefined &&
      !(Array.isArray(pairRuns) && pairRuns.every((at) => Number.isSafeInteger(at)))
    )
      throw new Error(t("{{where}} has bad pairRuns", { where }));
  }
}

/**
 * `saved` after `relay/hosts` answered `listed` and `removed`: each computer kept, with its own
 * name and routes, and a new one added. Only `removed` drops one (PLX-1351): a list without it may
 * come from a relay that lost its data, and dropping it would close a working LAN connection.
 */
export function mergeListed(
  saved: SavedAccount[],
  listed: RelayHost[],
  removed: string[] = [],
): { accounts: SavedAccount[]; changed: boolean } {
  const own = listed.find((h) => h.thisComputer)?.hostId;
  const kept = saved.filter((s) => s.hostId !== own && !removed.includes(s.hostId));
  const added = listed
    .filter((h) => !h.thisComputer && isRelayId(h.hostId))
    .filter((h) => !saved.some((s) => s.hostId === h.hostId))
    .map((h) => ({ hostId: h.hostId, name: h.name, routes: [] }));
  const accounts = [...kept, ...added];
  return { accounts, changed: added.length > 0 || kept.length !== saved.length };
}

/** What a failed `relay/hosts` says is down, from plxd's error kind. Undefined for anything else. */
export function outageOf(error: { data?: unknown }): Outage | undefined {
  const { kind, detail } = (error.data ?? {}) as { kind?: unknown; detail?: { paused?: unknown } };
  if (kind === "relayUnreachable") return detail?.paused === true ? "paused" : "relay";
  return kind === "clerkUnreachable" ? "clerk" : undefined;
}

/**
 * Whether `plxd dial`'s stderr says Parallax Relay refused its stream with 503, which on a stream
 * is only `host_offline`: that computer's plxd isn't connected to the relay. Clerk being down
 * refuses a stream with 401, and shows as the account list's `clerkUnreachable` (`outageOf`).
 */
export const relayOffline = (stderr: string) =>
  /the relay's WebSocket failed: HTTP 503\b/.test(stderr);

/** Reads of the account's list that must fail in a row before the app says so, so a blip doesn't. */
const OUTAGE_READS = 2;

/**
 * Follows each read of the account's list, and calls `changed` when the notice to show changes. A
 * read that found a problem counts toward `OUTAGE_READS`, and one that didn't ends it.
 */
export class NoticeWatch<T extends string> {
  /** The notice to show, if any. */
  current?: T;
  private failed = 0;

  constructor(private readonly changed: () => void) {}

  /**
   * One read: the problem it found, if any. One that doesn't count can only end the notice. One
   * that's `sure` is no blip, so it shows at once.
   */
  read(found: T | undefined, counts = true, sure = false): void {
    if (found && !counts && !sure) return;
    this.failed = !found ? 0 : sure ? OUTAGE_READS : this.failed + 1;
    const next = this.failed >= OUTAGE_READS ? found : undefined;
    if (next === this.current) return;
    this.current = next;
    this.changed();
  }
}

/**
 * Whether the key and account that joined the relay are missing from `list`, with no mark that it
 * was removed. The relay may have lost its data, or it was removed before the relay kept marks.
 */
export const joinedNotListed = (
  { hosts, removed }: RelayHostsResult,
  joined: { hostId: string; user: string } | undefined,
  user: string | undefined,
): boolean =>
  !!joined &&
  joined.user === user &&
  !hosts.some((host) => host.hostId === joined.hostId) &&
  !removed?.includes(joined.hostId);

/** Which computers the account lists, which are online, and which it marks removed. */
export const listedKey = ({ hosts, removed }: RelayHostsResult): string =>
  [
    ...hosts.map((host) => `${host.hostId} ${host.online}`).sort(),
    ...(removed ?? []).map((hostId) => `removed ${hostId}`).sort(),
  ].join("\n");

/** A typed setup code's runs allowed per host an hour (0091), since a fake host sets no limit. */
export const MAX_PAIR_RUNS = 5;
const HOUR_MS = 60 * 60_000;

/** `runs` with one more at `now`, or undefined when `MAX_PAIR_RUNS` ran within the hour. */
export function countPairRun(runs: number[] | undefined, now: number): number[] | undefined {
  const recent = (runs ?? []).filter((at) => now - at < HOUR_MS);
  return recent.length >= MAX_PAIR_RUNS ? undefined : [...recent, now];
}

/** How long `waitForListener` waits for plxd to listen and reach the relay. */
const LISTENER_WAIT_MS = 15_000;

/**
 * Waits until plxd is listening and connected to the relay, as `plx connect` does before it shows
 * a code. Past `waitMs`, listening alone is enough, since the code still works on this network.
 * Resolves to why it isn't listening, for people, or undefined. `read` answers plxd's
 * `remote/sessions`, or an error for people.
 */
export async function waitForListener(
  read: () => Promise<Pick<RemoteSessionsResult, "listening" | "problem" | "relay"> | string>,
  waitMs = LISTENER_WAIT_MS,
  pollMs = 500,
): Promise<string | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const status = await read();
    if (typeof status === "string") return status;
    if (status.listening && status.relay?.connected) return undefined;
    if (Date.now() >= deadline)
      return status.listening
        ? undefined
        : (status.problem ?? t("This computer didn't start listening in time. Try again."));
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** How often a connection on a later route checks the better ones again (0091). */
export const RECHECK_MS = 60_000;
/**
 * How long a direct route waits after it failed having answered (0091), as T3's supervisor does.
 */
export const BENCH_MS = 5 * 60_000;

/**
 * One account computer's routes: what its dial tries, and moving to a better one. A dial tries the
 * routes not waiting out a failure: `plxd dial` races the direct ones with the relay 200 ms after
 * them, or at once on macOS and Linux when none is on this computer's networks, as away from home
 * (PLX-1553; Windows still waits the 200 ms), or takes the user's order, once they've set one
 * (`--in-order`). While the connection is on
 * a route with better ones, `recheck` probes those, every `RECHECK_MS` and when hosts.ts calls it
 * on a network change or focus, and `move` reconnects, over that route alone, once one answers with
 * the pinned key. It also does as a connection comes up, unless one moved within `RECHECK_MS`, since
 * the relay may have beaten the LAN by a moment. On the relay, `read` comes first, since the
 * computer's LAN address may be new since this device last asked (PLX-1795).
 *
 * A route that answered, a probe's or the dial's, but whose connection then never came up over it
 * waits `BENCH_MS`, so a flaky network can't bounce the connection. A connection that came up and
 * later ended, as on sleep, a network change, or the host restarting, holds nothing back.
 */
export class Routes {
  /** The route the current attempt went over, from `plxd dial`'s stderr. */
  route?: string;
  /** The faster way that attempt's messages go now, also from there. */
  carried?: Carried;
  private connected = false;
  /** The route a re-check found answering, until the connection it moved to comes up. */
  private probed?: string;
  private readonly benched = new Map<string, number>();
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;
  private editedWhileChecking = false;
  /** When a re-check last moved the connection. */
  private movedAt = -Infinity;

  constructor(
    private readonly options: {
      hostId: string;
      /** What this device keeps of the computer's routes. */
      choices: () => RouteChoices;
      /**
       * Reads the computer's routes over the connection into `choices`, as it comes up or `later`,
       * when this computer may have slept since. Never rejects.
       */
      read: (later: boolean) => Promise<void>;
      /** The first of `routes` to present the pinned key, with nothing sent; undefined for none. */
      probe: (routes: string[], inOrder: boolean) => Promise<string | undefined>;
      /** Reconnects, so the dial races the routes again. */
      move: () => void;
      now?: () => number;
    },
  ) {}

  /**
   * The routes a dial tries, in order: only the route a re-check found, for the move to it, so a
   * slower route above a working one can't lose the dial and be moved to again at every re-check.
   * Otherwise every route not waiting out a failure, and always the relay.
   */
  dial(): string[] {
    if (this.probed) return [this.probed];
    const list = this.list();
    const usable = this.usable(list);
    return list.filter((r) => isRelay(r) || usable.includes(r));
  }

  /** Whether a dial takes the routes in the user's order. */
  get inOrder(): boolean {
    return inOrder(this.options.choices());
  }

  private list(): string[] {
    return routeList(this.options.hostId, this.options.choices());
  }

  /** `routes` less those waiting out a failure. */
  private usable(routes: string[]): string[] {
    const now = (this.options.now ?? Date.now)();
    return routes.filter((r) => !((this.benched.get(r) ?? 0) > now));
  }

  /** The routes better than the one the connection is on. */
  private ahead(): string[] {
    if (!this.connected || !this.route) return [];
    return routesAhead(this.list(), this.route, this.inOrder);
  }

  /** The connection's status changed. */
  onStatus(status: "connecting" | "connected" | "failed"): void {
    if (status === "connected") {
      this.probed = undefined;
      this.connected = true;
      this.keepChecking();
      void this.options.read(false).then(() => {
        // A LAN that answers and then dies would otherwise take each connection back at once.
        if (this.now() - this.movedAt >= RECHECK_MS) void this.recheck();
      });
      return;
    }
    if (!this.connected) {
      // The dial reached this route, then the connection failed before it came up.
      if (status === "failed" && this.route) this.bench(this.route);
      // The dial after a move failed altogether.
      if (status === "failed" && this.probed) this.bench(this.probed);
      if (status === "failed") this.probed = undefined;
    }
    this.connected = false;
    this.route = undefined;
    this.carried = undefined;
    this.stop();
  }

  /** While on a route with better ones, probes those, and moves the connection when one answers. */
  async recheck(): Promise<void> {
    if (this.checking) return;
    const from = this.route;
    const routes = this.usable(this.ahead());
    if (!routes.length) return;
    this.checking = true;
    try {
      const answered = await this.options.probe(routes, this.inOrder);
      if (answered && this.connected && this.route === from) {
        this.probed = answered;
        this.movedAt = this.now();
        this.options.move();
      }
    } finally {
      this.checking = false;
      if (this.editedWhileChecking) {
        this.editedWhileChecking = false;
        void this.recheck();
      }
    }
  }

  /**
   * The user changed the routes, so each may be tried again. A connection not up, or over a route
   * that's gone, dials again. Any other checks now whether a route is ahead of it.
   */
  edited(): void {
    this.benched.clear();
    this.probed = undefined;
    if (!this.connected || !this.route || !this.list().includes(this.route)) {
      this.options.move();
      return;
    }
    this.keepChecking();
    if (this.checking) this.editedWhileChecking = true;
    else void this.recheck();
  }

  /**
   * Re-checks every `RECHECK_MS` while the connection has a better route, or is on the relay, where
   * the computer may report one later.
   */
  private keepChecking(): void {
    const onRelay = this.connected && this.route !== undefined && isRelay(this.route);
    if (onRelay || this.ahead().length)
      this.timer ??= setInterval(
        () => void this.options.read(true).then(() => this.recheck()),
        RECHECK_MS,
      );
    else this.stop();
  }

  /** Holds `route` back for `BENCH_MS`. A dial still tries the relay, but no re-check moves to it. */
  private bench(route: string): void {
    this.benched.set(route, this.now() + BENCH_MS);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  dispose(): void {
    this.stop();
  }

  private stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}

/** How long a computer fails before `Rest` slows its tries, and how far apart they are then. */
export const REST_MS = 60_000;

/**
 * Slows tries that cost the relay requests while a computer doesn't answer (0091): once they've
 * failed for `REST_MS`, it's on until `REST_MS` after the last one started. It looks at time alone,
 * since a dial's error can hide what the relay said behind a direct route's.
 */
export class Rest {
  private failingSince?: number;
  private triedAt = 0;

  get on(): boolean {
    const now = performance.now();
    return (
      this.failingSince !== undefined &&
      now - this.failingSince >= REST_MS &&
      now - this.triedAt < REST_MS
    );
  }

  /** A try starts. */
  tried(): void {
    this.triedAt = performance.now();
  }

  failed(): void {
    this.failingSince ??= performance.now();
  }

  /** The next try is due now, and the ones after it at the usual pace for `REST_MS`. */
  end(): void {
    this.failingSince = undefined;
  }
}

/**
 * The rest of the relay route among a connection's `routes`, which Parallax Connect's `pause` starts
 * too. Its direct ones keep their pace.
 */
export class RelayRest extends Rest {
  /** Whether the last dial left the relay out. */
  private leftOut = false;

  constructor(
    private readonly routes: () => string[],
    readonly pause: ConnectPause,
  ) {
    super();
  }

  override get on(): boolean {
    return this.pause.on || super.on;
  }

  /** Whether the pause kept the last dial from the relay. */
  get paused(): boolean {
    return this.pause.on && this.leftOut;
  }

  /** The routes a dial starting now tries: never none, which would stop the connection for good. */
  dial(): string[] {
    const routes = this.routes();
    const direct = routes.filter((route) => !isRelay(route));
    this.leftOut = this.on && direct.length > 0 && direct.length < routes.length;
    if (this.leftOut) return direct;
    if (direct.length < routes.length) this.tried();
    return routes;
  }

  /** Whether the relay rests and there's no other route, so a retry waits. */
  get holds(): boolean {
    return this.on && this.routes().every(isRelay);
  }
}

/** What `plxd dial --account --sign-in` prints, a line each. */
export type SignInAnswer =
  | { status: "approved"; name: string; routes: string[] }
  /** `silent` names the computers online that didn't answer it, so it let nothing join (0116). */
  | { status: "pending"; request: string; code: string; silent?: string[] }
  /** The user clicked Allow, and the computer waits for its own screen to confirm too. */
  | { status: "confirm" };

/**
 * `silent` as its `names` say it, or nothing without any. They may come from a computer that nothing
 * shows to be the user's, and stand beside a code, so they're kept short.
 */
export function silentNames(names: unknown): { silent?: string[] } {
  if (!Array.isArray(names)) return {};
  const silent = names
    .filter((name) => typeof name === "string")
    .map((name) =>
      name
        .replace(/\p{Cc}/gu, "")
        .slice(0, 64)
        .trim(),
    )
    .filter((name) => name)
    .slice(0, 10);
  return silent.length ? { silent } : {};
}

/** One line of `plxd dial --account --sign-in`'s output, or undefined for anything else. */
export function parseSignIn(line: string): SignInAnswer | undefined {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (value["status"] === "approved")
    return {
      status: "approved",
      name: typeof value["name"] === "string" ? value["name"] : "",
      routes: directRoutes(value["routes"]),
    };
  if (
    value["status"] === "pending" &&
    typeof value["request"] === "string" &&
    typeof value["code"] === "string" &&
    /^\d{6}$/.test(value["code"])
  )
    return {
      status: "pending",
      request: value["request"],
      code: value["code"],
      ...silentNames(value["unanswered"]),
    };
  if (value["status"] === "confirm") return { status: "confirm" };
  return undefined;
}

/**
 * A host's approved, removed, and read-only keys and approved host ids, as `access/merge` takes
 * them, with its counts of removed computers (0115). A plxd from before read-only devices leaves
 * out the read-only keys, and one from before the counts leaves them out. `joinedHosts` are the
 * computers whose proof it took (0116), which no merge carries.
 */
export type Lists = Pick<
  AccessState,
  | "approvedClients"
  | "removedClients"
  | "approvedHosts"
  | "allowedHosts"
  | "readOnlyClients"
  | "browserClients"
  | "hostRemovals"
> &
  Partial<Pick<AccessState, "joinedHosts">>;

/** `plxd dial` exits with this when no route answered. */
export const EXIT_UNAVAILABLE = 4;
/** `plxd dial --sign-in` exits with this when the computer says this one's key was removed. */
export const EXIT_REMOVED = 6;

/** What `lists` say of `key`, this computer's own, if they say it needs replacing (0091). */
export function keyStandingIn(
  key: string | undefined,
  lists: Pick<Lists, "removedClients" | "readOnlyClients">,
): KeyStanding | undefined {
  if (!key) return undefined;
  if (lists.removedClients.includes(key)) return "removed";
  return lists.readOnlyClients?.includes(key) ? "readOnly" : undefined;
}

/** What this app makes of the lists of the computers it reaches (`trustedLists`). */
export type Trusted<T> = {
  /** Those it takes lists from. */
  sources: T[];
  /** The computers marked as added with Allow alone. */
  allowed: Set<string>;
  /** How often each computer was removed and added back, as far as any of them knows (0115). */
  removals: Record<string, number>;
};

/**
 * Which of `known` this app takes lists from (0091), `own` being this computer's plxd, which it
 * always trusts. The rest need something that shows they're the user's (0116): `shown` have it from
 * outside the lists, as Tailscale or ssh vouches for them, `own` took their proof, or one of these
 * approves them. Any other may be one the relay made up, so it gets lists but gives none: nothing it
 * says reaches the user's other computers. One added with Allow alone gives none either, whatever
 * else a list says of it, unless `own` took its proof since, and marks count only from a computer that isn't marked itself, so a fake
 * one can't demote the real ones. A removed computer gives none, whatever it says of itself, and only
 * the removals it knows of still count, no returns. A mark or approval from before the last change to
 * a computer that `own` knows of doesn't count (0115). Each `relayId` must be what the connection
 * pins, never what the computer says of itself.
 */
export function trustedLists<T extends { relayId: string; state: Lists }>(
  known: T[],
  own: T | undefined,
  shown: Iterable<string> = [],
): Trusted<T> {
  const ours = own?.state.hostRemovals;
  const joined = own?.state.joinedHosts ?? [];
  const counted = ({ state }: T, name: "approvedHosts" | "allowedHosts") =>
    (state[name] ?? []).filter((id) => removalsOf(state.hostRemovals, id) >= removalsOf(ours, id));
  const marks = (each: T) => counted(each, "allowedHosts").filter((id) => !joined.includes(id));
  const allowed = new Set(own ? marks(own) : []);
  let gone: Removals = {};
  const out = new Set<string>();
  // Each mark or removal starts the walk again, as that computer may have vouched for another.
  for (;;) {
    const vouched = new Set([...shown, ...joined]);
    const gives = (each: T) =>
      each === own ||
      (vouched.has(each.relayId) &&
        !allowed.has(each.relayId) &&
        !isRemoved(ours, each.relayId) &&
        !out.has(each.relayId));
    for (let size = -1; size !== vouched.size;) {
      size = vouched.size;
      for (const each of known.filter(gives))
        for (const id of counted(each, "approvedHosts")) vouched.add(id);
    }
    const sources = known.filter(gives);
    const marked = allowed.size;
    for (const each of sources)
      if (each === own || !allowed.has(each.relayId)) for (const id of marks(each)) allowed.add(id);
    if (allowed.size !== marked) continue;
    const said = sources.map((each) =>
      each === own
        ? (ours ?? {})
        : withinReach(exceptOwn(each.state.hostRemovals, each.relayId), ours),
    );
    const removals = joinRemovals([gone, ...said]);
    const removed = sources.filter((each) => each !== own && isRemoved(removals, each.relayId));
    if (!removed.length) return { sources, allowed, removals };
    for (const { relayId } of removed) out.add(relayId);
    gone = joinRemovals([gone, ...said.map(onlyRemoved)]);
  }
}

/**
 * Every list in `states` together, with `hostIds`, the connected hosts' own relay ids, approved
 * too. A key removed anywhere is removed, and not approved, everywhere. A key read-only anywhere
 * is read-only everywhere. A computer added with Allow alone stays out of `approvedHosts`, the only
 * list an older client or plxd reads, so neither ever takes it for a computer the user verified. So
 * does one that `removals` say is removed, and a list behind on a computer doesn't count for it
 * (0115).
 */
export function unionLists(
  states: Lists[],
  hostIds: string[],
  removals: Record<string, number> = joinRemovals(states.map((s) => s.hostRemovals)),
): Lists {
  const removed = new Set(states.flatMap((s) => s.removedClients));
  const approved = new Set(states.flatMap((s) => s.approvedClients).filter((k) => !removed.has(k)));
  const listed = (name: "approvedHosts" | "allowedHosts") =>
    states.flatMap((s) => stillListed(s[name] ?? [], s.hostRemovals, removals));
  const allowed = new Set(listed("allowedHosts"));
  const hosts = new Set(
    [...listed("approvedHosts"), ...hostIds].filter(
      (id) => !allowed.has(id) && !isRemoved(removals, id),
    ),
  );
  const readOnly = new Set(states.flatMap((s) => s.readOnlyClients ?? []));
  const browsers = new Set(states.flatMap((s) => s.browserClients ?? []));
  return {
    approvedClients: [...approved].sort(),
    removedClients: [...removed].sort(),
    approvedHosts: [...hosts].sort(),
    ...(allowed.size > 0 && { allowedHosts: [...allowed].sort() }),
    ...(readOnly.size > 0 && { readOnlyClients: [...readOnly].sort() }),
    ...(browsers.size > 0 && { browserClients: [...browsers].sort() }),
    ...(Object.keys(removals).length > 0 && { hostRemovals: removals }),
  };
}

/**
 * Whether `state` lacks anything in `union`, so the host needs an `access/merge`. A plxd that
 * doesn't keep counts of removed computers (0115), not `counts`, can't lack one, and neither can one
 * from before 0116 lack which read-only keys are browsers'.
 */
export function lacks(
  state: Lists & Pick<AccessState, "requireApproval">,
  union: Lists,
  counts = true,
): boolean {
  const has = (list: string[], want: string[]) => want.every((each) => list.includes(each));
  return (
    !has(state.approvedClients, union.approvedClients) ||
    !has(state.removedClients, union.removedClients) ||
    !has(state.approvedHosts, union.approvedHosts) ||
    !has(state.allowedHosts ?? [], union.allowedHosts ?? []) ||
    !has(state.readOnlyClients ?? [], union.readOnlyClients ?? []) ||
    (state.requireApproval !== undefined &&
      !has(state.browserClients ?? [], union.browserClients ?? [])) ||
    (counts &&
      Object.entries(union.hostRemovals ?? {}).some(
        ([id, count]) => removalsOf(state.hostRemovals, id) < (count ?? 0),
      ))
  );
}

/**
 * The computers `state` still lists though `removals` say they're removed (0115): what an older
 * plxd, which keeps no counts, must be told to forget at each sync.
 */
export const listedThoughRemoved = (state: Lists, removals: Record<string, number>): string[] => [
  ...new Set(
    [...state.approvedHosts, ...(state.allowedHosts ?? [])].filter((id) => isRemoved(removals, id)),
  ),
];

/**
 * `run`, called as often as anything asks, never twice at once: a call while it runs makes it run
 * once more after, so a trigger that came mid-run isn't lost.
 */
export function coalesced(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
}
