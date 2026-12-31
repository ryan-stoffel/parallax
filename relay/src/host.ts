import { DurableObject } from "cloudflare:workers";

import { backToDevelopment } from "./clerk";

import {
  type HostJwk,
  isHostJwk,
  Limiter,
  randomToken,
  same,
  sha256,
  thumbprint,
  verifyEs256,
} from "./crypto";
import { type Env, json } from "./index";
import { logError, logEvent, logged, scrub, short } from "./log";
import { turnMeter } from "./meter";
import { MAX_SEALED, type Notification } from "./push";
import { JOIN_TIMEOUT, streamObject } from "./stream";
import { type TurnCredential, turnReady } from "./turn";
import { MAX_HOSTS } from "./user";

/** The user a host is registered to, and its key. */
type Owner = { user: string; hostId: string; jwk: HostJwk; name: string };

/** Who opened a stream, as its `open` frame tells plxd (0108): the hosted browser client, or the
 *  holder of guest link `guest`. An ordinary stream has none. */
export type Mark = { client: "hosted" } | { guest: string };

/** The streams open to this host, by id, each its own [`StreamRelay`]. `spare` marks the one
 *  plxd keeps waiting for the next client (0091). `at` is when plxd was last asked to join a
 *  client's stream, which [`settleStreams`] reads to ask again after a dropped link (PLX-1547).
 *  `mark` is a marked stream's, which every `open` for it carries. A spare has none. */
type Streams = Record<string, { spare?: true; pending?: true; at?: number; mark?: Mark }>;

/** plxd's live guest links (0108), by link id: the SHA-256 of each one's relay pass in hex, and
 *  its expiry in ms since the epoch. */
type Guests = Record<string, { pass: string; expires: number }>;

/** Guests' bytes this UTC day, in all and by link, from their streams' reports. */
type GuestTraffic = { day: string; bytes: number; links: Record<string, number> };

/** The account's other plxds whose app read this host in their list, by host id, and until when, in ms
 *  since the epoch, each hears of its changes (PLX-2016). */
type Watchers = Record<string, number>;

/** A guest link's id as plxd makes it: 16 random bytes in base64url. */
export const LINK_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * Guests' budgets (0108), apart from the owner's and inside the host's own: all of a host's guests
 * together, and each link. Opens and tickets are per minute, bytes per UTC day. Guests stop at their
 * share, so the owner keeps at least 20 of [`LIMITS.opens`] and 12 of [`MAX_STREAMS`]. Bytes come
 * from streams' reports, each within [`REPORT_BYTES`] of the truth, so the guests' 4 streams stop
 * below 256 + 4 × 8 = 288 MiB, and the owner keeps at least 1,760 MiB of [`MAX_DAILY_BYTES`].
 */
export const GUEST_LIMITS = {
  links: 20,
  opens: 10,
  streams: 4,
  bytes: 256 * 1_048_576,
  linkTickets: 6,
  linkStreams: 2,
  linkBytes: 128 * 1_048_576,
};

/** Why the relay refused a request, with its HTTP status, and its clock for a proof at the wrong
 *  time. */
export type Refusal = { status: number; error: string; now?: number };

/** A host's registration. `listed` says its object told the account, which one on code from before
 *  PLX-1612 leaves to the Worker. */
export type Registered = { hostId: string; name: string; listed?: true };

/** Why a registration is taken back, from what `UserAccount.joined` answered, or null to keep it.
 *  Anything but the two refusals keeps it. */
export function notJoined(answer: unknown): Refusal | null {
  if (answer === "full") return { status: 403, error: "too_many_hosts" };
  return answer === "deleted" ? { status: 401, error: "unauthorized" } : null;
}

/** What plxd answers a webhook with. */
export type HookReply = { status: number; body: unknown };

/** How long a client's ticket works, as plxd's own WebSocket tickets (0065). */
const TICKET_LIFETIME = 30_000;
/** How long the relay waits for plxd to answer a webhook. */
const HOOK_TIMEOUT = 10_000;
/** How long a connect waits for plxd to reconnect when its control socket is gone (PLX-1547).
 *  Shorter than the 10 s a client's dial waits (`REQUEST_TIMEOUT` in daemon/src/remote.rs), so
 *  one released late still has a client to join the stream it makes. */
export const HOST_WAIT = 7_000;
/** A connect waits only when plxd's control socket closed within this, so one to a host that's
 *  been away a while answers `host_offline` at once. */
const RECONNECT_WINDOW = 60_000;
/** How long plxd may be silent and still be listed as online (PLX-1943). It pings every 4 s (`PING`
 *  in daemon/src/relay.rs), but one from before PLX-1419 pings only every minute. */
export const SILENT = 75_000;
/** How many clients' streams a host may have open at once, its spare included. */
export const MAX_STREAMS = 16;
/** How many stream ids, minted by Workers at plxd's edge, a host's object keeps for its next
 *  streams (PLX-1623). Enough for a burst of connects before plxd's joins refill it. */
export const MAX_MINTED = 8;
/** The header the Worker puts stream ids it minted in, comma-separated, on plxd's control socket
 *  request. The Worker always sets it, so what plxd sent there never arrives (PLX-1623). */
export const MINTED_HEADER = "x-parallax-minted";
/** How many ids the Worker mints for a control socket: the first spare and its standby, and two
 *  for clients that come before plxd's first join refills the queue. */
export const CONTROL_MINTED = 4;
/** How many ids the Worker mints each time plxd joins a stream. Each stream uses one, so two
 *  fill the queue back up after a burst, or after streams plxd never joined. */
export const JOIN_MINTED = 2;

/** `id` when it's a stream object's unique id, which the Worker minted, else undefined. */
function mintedId(env: Env, id: unknown) {
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return undefined;
  try {
    env.STREAMS.idFromString(id);
    return id;
  } catch {
    return undefined;
  }
}
/** How many bytes a host's streams may carry in a UTC day, both ways together. */
export const MAX_DAILY_BYTES = 2 * 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The share of that at which the apps start to warn, as `NEAR_CAP` in apps/desktop/src/protocol/relayCap.ts. */
export const NEAR_CAP = 0.8;
/** How long after its app read the list a plxd hears that it changed (PLX-2016). An open app reads it
 *  every few minutes, which renews this once half is gone. */
export const WATCH = 60 * 60_000;
/** The largest removal statement the relay passes on, as plxd caps it. */
export const MAX_REMOVAL = 8192;
/** How many webhook URLs plxd may list. */
const MAX_HOOK_URLS = 1_000;
/** How long the relay waits for a webhook's body. */
const BODY_TIMEOUT = 10_000;

// T3 Connect's webhook limits (infra/relay/src/hooks).
export const MAX_HOOK_BYTES = 1_048_576;
const HOOK_LIFETIME = 24 * 60 * 60 * 1000;
const MAX_HELD = 1_000;
const MAX_HELD_BYTES = 50 * 1_048_576;
const MAX_HELD_PER_HOOK = 100;
/** A held webhook plxd couldn't take (429, 5xx, or no answer) is tried again after this,
 *  doubling per try up to [`MAX_RETRY`], as T3's inbox does. */
const FIRST_RETRY = 10_000;
const MAX_RETRY = 10 * 60_000;
/** The soonest the inbox's alarm wakes again. */
const MIN_ALARM = 1_000;

/** Per-host limits, each per minute. `hostConnect` counts only connections with a valid proof;
 *  the Worker limits anonymous attempts per address. `opens` counts clients' streams, each opened
 *  with a Clerk token or with a ticket, which counts when it's issued. `spares` counts the spare
 *  streams plxd asks for, and `turns` the TURN credentials. */
export const LIMITS = {
  register: 10,
  hostConnect: 12,
  opens: 30,
  spares: 30,
  hooks: 600,
  hookUrl: 60,
  pushes: 60,
  removals: 30,
  turns: 20,
};

/** The methods a webhook may use, as T3's. */
export const HOOK_METHODS = new Set(["GET", "POST", "PUT", "PATCH"]);

/** A webhook's headers as plxd gets them: without hop-by-hop ones, cookies, and the proxies'. */
export function forwarded(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (DROPPED_HEADERS.has(name) || DROPPED_PREFIXES.some((p) => name.startsWith(p))) continue;
    kept[name] = value;
  }
  return kept;
}

/** Headers a webhook doesn't pass on: hop-by-hop, cookies, and the proxies' own. */
const DROPPED_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "upgrade",
  "content-length",
  "cookie",
  "x-real-ip",
]);
const DROPPED_PREFIXES = ["cf-", "x-forwarded-", "proxy-"];

/** The header plxd names itself in on `GET /v1/hosts` for its app, to hear on its control socket when
 *  that list changes (PLX-2016). It counts only for a host on the account that asks. */
export const WATCH_HEADER = "x-parallax-watch";

/** What plxd signs, with the time in milliseconds, to open its control socket. */
export const hostMessage = (hostId: string, at: number) => `parallax-relay-host\n${hostId}\n${at}`;

/** How old a control socket's proof may be, by the relay's clock, as 0065's `DPoP` proofs. */
const PROOF_PAST = 5 * 60_000;
/** How far ahead of the relay's clock a proof may be. Little, since the relay takes only proofs
 *  newer than the last: one far ahead would refuse plxd's next ones until its clock caught up. */
const PROOF_FUTURE = 30_000;

/** The header a `clock_skew` refusal carries the relay's time in, in milliseconds. */
export const TIME_HEADER = "x-parallax-relay-time";

/** The header plxd's proof comes in: `<milliseconds>.<signature>`. */
export const PROOF_HEADER = "x-parallax-host-proof";

/** The header plxd lists the streams it still holds in, comma-separated, on opening its control
 *  socket. A plxd from before PLX-1419 sends none, as its streams end with its last connection. */
export const STREAMS_HEADER = "x-parallax-host-streams";

/** The header a plxd's proof of itself comes in on another plxd's routes (0101):
 *  `<caller host id>.<milliseconds>.<signature>`. */
export const PEER_HEADER = "x-parallax-peer";

/** What a plxd signs, with the time in milliseconds, to use `route`: `hosts`, or
 *  `connect/<target host id>`. */
export const peerMessage = (hostId: string, route: string, at: number) =>
  `parallax-relay-peer\n${hostId}\n${route}\n${at}`;

/** A webhook URL's key: the SHA-256 of its raw `<hookId>/<token>`, as plxd lists it. */
export const hookKey = (hookId: string, token: string) => sha256(`${hookId}/${token}`);

/** What plxd signs to register under the user of a Clerk token with SHA-256 `tokenHash`. */
export const registerMessage = (hostId: string, tokenHash: string) =>
  `parallax-relay-register\n${hostId}\n${tokenHash}`;

/**
 * One host on the relay, named by its id: who it's registered to, plxd's live socket, which of
 * its clients' streams are open, its traffic, and the webhooks held while it's away. Each stream's
 * bytes cross its own [`StreamRelay`], which reports them here (0091). Its WebSockets hibernate,
 * so an idle host costs nothing.
 */
export class HostRelay extends DurableObject<Env> {
  private limits = new Limiter();
  /** Unused tickets, the user each was for, and the mark of the stream each opens. */
  private tickets = new Map<string, { user: string; expires: number; mark?: Mark }>();
  /** Webhooks sent to plxd, waiting for its answer, by delivery id. */
  private waiting = new Map<string, (reply: HookReply) => void>();
  private delivering = false;
  /** Today's bytes through this host's streams, as saved. */
  private traffic?: { day: string; bytes: number };
  /** When plxd's control socket last closed or was replaced. In memory: an object evicted since then has been
   *  without plxd for longer than [`RECONNECT_WINDOW`]. */
  private hostLeft = 0;
  /** Connects waiting for plxd's next control socket, each woken by it or by its own timer. */
  private arrivals = new Set<() => void>();
  /** The proof time of plxd's current control socket, as saved in `lastProof`, which [`host`]
   *  matches against each socket's tag (PLX-1641). */
  private proof?: number;
  /** How many times this host was removed, so what was under way then can tell (PLX-1612). In
   *  memory, since an eviction ends that work too. */
  private removals = 0;
  /** The [`Watchers`] told of a change whose app hasn't read the list since, so isn't told again. In
   *  memory: once this object sleeps, after about 10 quiet seconds, the next change tells them again.
   *  Saving it would cost more than those messages: a row written costs as much as six, and each read
   *  after a change would write one. */
  private told = new Set<string>();
  /** The last change of this host's registration to start: see [`inTurn`]. */
  private changes: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // plxd's keepalive, answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.proof = await ctx.storage.get<number>("lastProof");
    });
  }

  /** The held webhooks' table, made on first use, so a host id nobody registered stores nothing. */
  private held() {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS held (
      id TEXT PRIMARY KEY, received INTEGER NOT NULL, hook TEXT NOT NULL, size INTEGER NOT NULL,
      head TEXT NOT NULL, body BLOB NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0)`);
    sql.exec("DELETE FROM held WHERE received < ?", Date.now() - HOOK_LIFETIME);
    return sql;
  }

  /**
   * Adds `bytes` to today's traffic, saved at once, and answers whether the host is still within
   * [`MAX_DAILY_BYTES`]. Streams report every [`REPORT_BYTES`], within [`REPORT_AFTER`] of a frame,
   * and when they close, so this saves about as often as 0068's host object did, plus at most once
   * per [`REPORT_AFTER`] for each stream carrying frames.
   */
  private async count(bytes: number): Promise<boolean> {
    const traffic = await this.today();
    if (bytes > 0) {
      const warned = traffic.bytes >= MAX_DAILY_BYTES * NEAR_CAP;
      traffic.bytes += bytes;
      await this.ctx.storage.put("traffic", traffic);
      if (!warned && traffic.bytes >= MAX_DAILY_BYTES * NEAR_CAP) this.listChanged(true);
    }
    return traffic.bytes <= MAX_DAILY_BYTES;
  }

  /** This UTC day's traffic, which starts again from nothing at 00:00 UTC. */
  private async today() {
    const day = new Date().toISOString().slice(0, 10);
    if (this.traffic?.day !== day) {
      const saved = await this.ctx.storage.get<{ day: string; bytes: number }>("traffic");
      this.traffic = { day, bytes: saved?.day === day ? saved.bytes : 0 };
    }
    return this.traffic;
  }

  private async streams() {
    return (await this.ctx.storage.get<Streams>("streams")) ?? {};
  }

  /**
   * A new stream for plxd to join, armed with the hash of the one-time token plxd is sent with
   * it, and counted as open. A spare waits for the next client. The spare and an ordinary
   * client each have their own standby id from `minted`. A marked stream (0108) uses neither,
   * and a guest's counts against the guests' streams too.
   */
  protected async newStream(user: string, wantSpare: boolean, proofRoute = false, mark?: Mark): Promise<Refusal | { stream: string }> {
    const spare = wantSpare && !mark;
    const reserved = await this.ctx.blockConcurrencyWhile(async () => {
      const owner = await this.owner();
      if (owner?.user !== user) return { status: 404, error: "not_found" } as Refusal;
      const host = this.host();
      if (!host) return { status: 503, error: "host_offline" } as Refusal;
      const proof = await this.ctx.storage.get<number>("lastProof");
      const streams = await this.streams();
      if (Object.keys(streams).length >= MAX_STREAMS || (mark && "guest" in mark && !guestRoom(streams, mark.guest)))
        return { status: 429, error: "too_many_streams" } as Refusal;
      const minted = (await this.ctx.storage.get<string[]>("minted")) ?? [];
      const fresh = (purpose: string) => minted.shift() ?? this.mintHere(purpose);
      const standby = spare ? await this.nextSpare(fresh) : undefined;
      // Keep the spare refill's standby independent of a concurrent client. Consume the
      // client's standby in the same confirmed write as its slot, even if arm later fails.
      const clientStandby = !spare && !mark && !proofRoute
        ? await this.ctx.storage.get<string | null>("clientStandby")
        : undefined;
      const stream = standby?.id ?? clientStandby ?? fresh("stream");
      // Only local storage is gated. Hashing and remote arm must allow reports and reconnects.
      streams[stream] = spare ? { pending: true, spare: true } : { pending: true, ...(mark ? { mark } : {}) };
      await this.ctx.storage.put({
        streams,
        minted,
        ...(standby ? { standby: standby.next } : {}),
        ...(clientStandby ? { clientStandby: null } : {}),
      });
      return { stream, owner, host, proof };
    });
    if ("error" in reserved) return reserved;
    const { stream, owner, host, proof } = reserved;
    return this.announce(owner, stream, host, proof, spare, proofRoute, mark);
  }

  /**
   * Arms the reserved `stream` with a new one-time token, and a guest's stream with its link, and
   * sends plxd `open` for it on `host`, the control socket opened with `proof`, with its `mark`
   * (0108). A reconnect, removal, `gone`, or report during the arm cancels it, and the stream closes.
   */
  private async announce(owner: Owner, stream: string, host: WebSocket, proof: number | undefined,
    spare: boolean, proofRoute = false, mark?: Mark): Promise<Refusal | { stream: string }> {
    const object = this.streamObject(owner.hostId, stream)!;
    try {
      const token = randomToken();
      const guest = mark && "guest" in mark ? { guest: mark.guest } : {};
      const transport = await this.armStream(object, { hostId: owner.hostId, stream, tokenHash: await sha256(token), ...guest }, spare, proofRoute);
      const published = await this.ctx.blockConcurrencyWhile(async () => {
        const currentProof = await this.ctx.storage.get<number>("lastProof");
        const current = await this.streams();
        // Reconnect, removal, gone or a report may have canceled the reservation during arm.
        if (!current[stream] || currentProof !== proof || !this.host()) return false;
        current[stream] = spare ? { spare: true } : { at: Date.now(), ...(mark ? { mark } : {}) };
        await this.ctx.storage.put<Streams>("streams", current);
        host.send(JSON.stringify({ t: "open", stream, token, ...(spare ? { spare } : {}), ...transport, ...mark }));
        return true;
      });
      if (!published) {
        await this.streamObject(owner.hostId, stream)?.close(1000, "admission canceled");
        await this.forgetStream(stream);
        return { status: 503, error: "host_offline" };
      }
      return { stream };
    } catch (error) {
      // An arm may have committed before its RPC failed. Close before releasing capacity.
      await this.streamObject(owner.hostId, stream)?.close(1000, "admission failed");
      await this.forgetStream(stream);
      throw error;
    }
  }

  /**
   * The id for a spare and the next standby (PLX-1574). A stream object Cloudflare made a moment
   * ago is sometimes slow to reach for its first seconds, so each spare takes the standby the last
   * spare made, saved as `standby`, else a new object. The next standby is made now, with a call
   * that stores nothing, so it has aged by the time a spare needs it. `fresh` gives each new id.
   * The caller saves `next`. A standby holds nothing, no socket and no alarm, so one that's never
   * used costs nothing.
   */
  private async nextSpare(fresh: (purpose: string) => string) {
    const saved = await this.ctx.storage.get<string>("standby");
    const id = saved ?? fresh("spare");
    const next = fresh("standby");
    this.ctx.waitUntil(
      this.env.STREAMS.get(this.env.STREAMS.idFromString(next))
        .hostJoined()
        .catch((error) => logError("host.standby", this.context(), error)),
    );
    return { id, next };
  }

  /**
   * A stream id minted here, only when `minted` is empty, logged as `host_minted` so a queue that
   * runs dry shows up (PLX-1623). A stream whose id this object minted while running far from plxd
   * stays slow on plxd's side wherever it runs.
   */
  private mintHere(purpose: string) {
    logEvent("host_minted", { ...this.context(), for: purpose });
    return this.env.STREAMS.newUniqueId().toString();
  }

  /** Adds `ids`, which a Worker at plxd's edge minted, to `minted`, keeping the last
   *  [`MAX_MINTED`]. Answers the queue for the caller to save in its own write. */
  private async queueMinted(ids: (string | undefined)[]) {
    const queued = (await this.ctx.storage.get<string[]>("minted")) ?? [];
    for (const id of ids) {
      const valid = mintedId(this.env, id);
      if (valid && !queued.includes(valid)) queued.push(valid);
    }
    return queued.slice(-MAX_MINTED);
  }

  /**
   * Ids the Worker minted at plxd's edge after plxd joined one of this host's streams, for later
   * streams (PLX-1623). One of the [`JOIN_MINTED`] ids replenishes a missing client standby
   * (PLX-1551). Only the Worker calls this.
   */
  async supply(ids: string[]) {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!(await this.owner())) return;
      const minted = await this.queueMinted(ids);
      // A read creates the object without arming it. If it fails, arm can still create it.
      if (minted.length && !(await this.ctx.storage.get("clientStandby"))) {
        const clientStandby = minted.pop()!;
        await this.ctx.storage.put({ minted, clientStandby });
        this.ctx.waitUntil(
          this.env.STREAMS.get(this.env.STREAMS.idFromString(clientStandby))
            .clientJoined()
            .catch((error) => logError("host.clientStandby", this.context(), error)),
        );
      } else {
        await this.ctx.storage.put("minted", minted);
      }
    });
  }

  /** Move the faster id to the front only if it is still queued (PLX-1781).
   * A lost write costs only the order. Spending an id still requires a confirmed reservation. */
  async prefer(id: string) {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (!(await this.owner())) return;
      const minted = (await this.ctx.storage.get<string[]>("minted")) ?? [];
      const index = minted.indexOf(id);
      if (index <= 0) return;
      minted.splice(index, 1);
      minted.unshift(id);
      await this.ctx.storage.put("minted", minted, { allowUnconfirmed: true });
    });
  }

  /** Test subclasses can route bytes locally while retaining this authority's slot transitions. */
  protected streamObject(hostId: string, stream: string): Pick<import("./stream").StreamRelay,
    "arm" | "close" | "hostJoined" | "clientJoined" | "taken" | "hostGone"> | null {
    return streamObject(this.env, hostId, stream);
  }

  protected async armStream(object: NonNullable<ReturnType<HostRelay["streamObject"]>>,
    armed: { hostId: string; stream: string; tokenHash: string; guest?: string }, _spare: boolean, _proof = false): Promise<Record<string, boolean>> {
    await object.arm(armed);
    return {};
  }

  private async forgetStream(stream: string) {
    await this.ctx.blockConcurrencyWhile(async () => {
      const streams = await this.streams();
      if (stream in streams) {
        delete streams[stream];
        await this.ctx.storage.put<Streams>("streams", streams);
      }
    });
  }

  /** Closes the objects of the open streams `ids` names, every one when it's not given, and forgets
   *  them. */
  private async closeStreams(hostId: string, code: number, reason: string, ids?: string[]) {
    const armed = await this.ctx.blockConcurrencyWhile(async () => {
      const streams = await this.streams();
      const closing = ids ?? Object.keys(streams);
      // Pending arms own their eventual close, after arm has finished.
      const armed = closing.filter((id) => !streams[id]?.pending);
      // Nothing is written back when the host was removed meanwhile.
      const listed = closing.filter((id) => id in streams);
      for (const id of listed) delete streams[id];
      if (listed.length) await this.ctx.storage.put<Streams>("streams", streams);
      return armed;
    });
    await this.closeObjects(hostId, code, reason, armed);
  }

  /** Closes the objects of the streams `ids` names. */
  private async closeObjects(hostId: string, code: number, reason: string, ids: string[]) {
    await Promise.all(
      ids.map((id) =>
        this.streamObject(hostId, id)
          ?.close(code, reason)
          .catch((error) => logError("host.closeStreams", this.context(), error)),
      ),
    );
  }

  /**
   * Settles which streams plxd's new control connection starts with: how many stay, and which to
   * announce again on it. Each stream has its own socket, so it can outlive a control connection.
   * plxd lists a stream before its join reaches the object. Keep a listed stream with plxd's
   * end, or a client still waiting for that join on its original token and deadline (PLX-1777).
   * The list alone can't prove a socket survived a deploy.
   *
   * A client's stream plxd was asked to join within [`JOIN_TIMEOUT`], that plxd doesn't list and
   * never joined, is announced again (PLX-1547): its `open` went into a link that had died
   * unnoticed, and its client is still waiting at the stream's object. It stays pending until
   * [`announce`] runs. Each stream asked about costs its object a wake, as closing it does.
   */
  private async settleStreams(hostId: string, held: string | null) {
    const streams = await this.streams();
    const ids = Object.keys(streams);
    const listed = new Set(held?.split(","));
    const now = Date.now();
    const fates = await Promise.all(
      ids.map(async (id): Promise<"stays" | "again" | "gone"> => {
        const { spare, pending, at } = streams[id]!;
        const holding = listed.has(id);
        const recent = !spare && !pending && at !== undefined && now - at < JOIN_TIMEOUT;
        if (!holding && !recent) return "gone";
        const stream = this.streamObject(hostId, id);
        try {
          if (await stream?.hostJoined()) return holding ? "stays" : "gone";
          if (holding && recent && (await stream?.clientJoined())) return "stays";
        } catch (error) {
          logError("host.settleStreams", this.context(), error);
        }
        return holding ? "gone" : "again";
      }),
    );
    const pick = (fate: string) => ids.filter((_, index) => fates[index] === fate);
    const again = await this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.streams();
      const marked = pick("again").filter((id) => current[id]);
      // Each keeps its mark (0108), which `announce` sends again.
      const again = marked.map((id) => ({ id, mark: current[id]!.mark }));
      for (const { id, mark } of again) current[id] = { pending: true, ...(mark ? { mark } : {}) };
      if (marked.length) await this.ctx.storage.put<Streams>("streams", current);
      return again;
    });
    await this.closeStreams(hostId, 1000, "the host reconnected", pick("gone"));
    return { kept: pick("stays").length, again };
  }

  /** plxd's control socket. When there's none and plxd left within [`RECONNECT_WINDOW`], waits up
   *  to [`HOST_WAIT`] for it to reconnect (PLX-1547). Callers count the request before this. At
   *  most [`MAX_STREAMS`] wait at once, since no more could get a stream, and the rest answer at
   *  once. */
  private async reachHost() {
    const host = this.host();
    if (host || Date.now() - this.hostLeft > RECONNECT_WINDOW || this.arrivals.size >= MAX_STREAMS)
      return host;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.arrivals.delete(done);
        resolve();
      };
      const timer = setTimeout(done, HOST_WAIT);
      this.arrivals.add(done);
    });
    return this.host();
  }

  private owner() {
    return this.ctx.storage.get<Owner>("owner");
  }

  /**
   * plxd's current control socket: the open one tagged with the proof it was opened with, when
   * that's the last proof this object took (PLX-1641). Being open isn't enough: a socket this
   * object closed, whose other end never answered, can read open again after two hibernations
   * (workerd #7595), and a replaced socket must never be picked.
   */
  private host() {
    if (this.proof === undefined) return undefined;
    return this.ctx.getWebSockets(proofTag(this.proof)).find((ws) => ws.readyState === WebSocket.OPEN);
  }

  /**
   * Whether plxd's control socket is open and plxd pinged on it lately, or just opened it. Nothing
   * closes the socket of a computer that slept or lost its network, so an open one alone doesn't say
   * it's there (PLX-1943). Only the list asks this: a connect still counts on an open socket, since
   * a plxd whose link just dropped is given the stream once it's back.
   */
  private heard() {
    const host = this.host();
    if (!host) return false;
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(host)?.getTime() ?? 0;
    const opened = (host.deserializeAttachment() as number | null) ?? 0;
    return Date.now() - Math.max(pinged, opened) < SILENT;
  }

  /** Whether `ws` is plxd's current control socket, as [`host`] picks it. */
  private current(ws: WebSocket) {
    return this.latest(ws) && ws.readyState === WebSocket.OPEN;
  }

  /** Whether `ws` was opened with the last proof this object took, so none replaced it. */
  private latest(ws: WebSocket) {
    return this.proof !== undefined && this.ctx.getTags(ws).includes(proofTag(this.proof));
  }

  /**
   * Tells the plxds whose app read this host in its list that the list changed (PLX-2016): this host
   * came, went, or with `cap` neared its daily limit, which its own app warns of too. It says no more
   * than that, and the app reads the list again as it always did.
   */
  private listChanged(cap = false) {
    this.ctx.waitUntil(
      logged(
        "host.listChanged",
        () => this.context(),
        async () => {
          const owner = await this.owner();
          if (!owner) return;
          if (cap) await this.tellHosts(owner.user);
          const watchers = (await this.ctx.storage.get<Watchers>("watchers")) ?? {};
          const untold = Object.keys(watchers).filter((id) => watchers[id]! > Date.now() && !this.told.has(id));
          for (const id of untold) this.told.add(id);
          await this.tellEach(owner.user, untold);
        },
      ),
    );
  }

  /** Tells `user`'s plxds but `hostId`'s that the list changed: `hostId` joined their account or left it,
   *  and nobody watches a host that's new. */
  private accountChanged(user: string, hostId: string) {
    this.ctx.waitUntil(
      logged(
        "host.accountChanged",
        () => this.context(),
        async () => {
          const ids = await this.twice("host.accountChanged", () =>
            this.env.USERS.get(this.env.USERS.idFromName(user)).hosts(),
          );
          await this.tellEach(user, ids.filter((id) => id !== hostId));
        },
      ),
    );
  }

  private async tellEach(user: string, ids: string[]) {
    await Promise.all(
      ids.map((id) =>
        this.twice("host.tellHosts", () => this.env.HOSTS.get(this.env.HOSTS.idFromName(id)).tellHosts(user)).catch((error) => {
          this.told.delete(id);
          logError("host.tellHosts", this.context(), error);
        }),
      ),
    );
  }

  /** What `call` answers, with a second try when it fails, which is logged as `event`. */
  private async twice<T>(event: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      logError(event, this.context(), error);
      return call();
    }
  }

  /** Word from another of `user`'s hosts that their list changed, for plxd here, if this host is theirs and
   *  online. One that's offline misses nothing: its app reads the list once plxd's link is back. */
  async tellHosts(user: string) {
    const owner = await this.owner();
    if (owner?.user === user) this.host()?.send(JSON.stringify({ t: "hosts" }));
  }

  /** Notes that plxd `id`'s app reads this host in its list now, so it hears of the next change. Saved
   *  only once half of [`WATCH`] is gone, and for no more hosts than an account has. */
  private async watched(id: string) {
    this.told.delete(id);
    const now = Date.now();
    const watchers = (await this.ctx.storage.get<Watchers>("watchers")) ?? {};
    if ((watchers[id] ?? 0) > now + WATCH / 2) return;
    const others = Object.entries(watchers).filter(([other, until]) => other !== id && until > now);
    others.sort(([, a], [, b]) => b - a);
    await this.ctx.storage.put<Watchers>("watchers", Object.fromEntries([[id, now + WATCH], ...others.slice(0, MAX_HOSTS - 2)]));
  }

  /** What a log line says about this object and, when there is one, the socket `ws`. */
  private context(ws?: WebSocket) {
    return {
      object: "host",
      id: short(this.ctx.id.toString()),
      host: ws && this.ctx.getTags(ws).find((tag) => tag !== "host"),
    };
  }

  /** Closes plxd's control socket, which is every WebSocket this object holds. */
  private closeHost(code: number, reason: string) {
    for (const ws of this.ctx.getWebSockets("host")) {
      logEvent("socket_closing", { ...this.context(ws), by: "relay", code, reason });
      ws.close(code, reason);
    }
  }

  /**
   * Runs one change of this host's registration at a time: what it saves here, and what it then
   * tells the account. Else a removal's word to the account could land after a later registration's,
   * and leave the host registered but off the account's list (PLX-1612). Connects don't wait for it.
   *
   * A turn has no time limit. It waits only for storage and for calls to other objects, which end or
   * throw, and going on without an account's answer would bring that race back. One that did hang
   * would hold up only this host's registrations and removals, until its object restarts.
   */
  private inTurn<T>(change: () => Promise<T>): Promise<T> {
    const turn = this.changes.then(change);
    this.changes = turn.catch(() => {});
    return turn;
  }

  /**
   * The end of a registration under `user`, in its turn: puts this host on the account's list, with a
   * second try when the call fails. An account deleted or filled meanwhile refuses it, and the host
   * is forgotten again. Only those two answers do that: an account's object still on code from before
   * PLX-1612 answers nothing during a deploy, and the registration stays. `fresh` when the host wasn't
   * `user`'s before, which the account's other computers hear of.
   */
  private async join(user: string, hostId: string, fresh: boolean): Promise<Refusal | null> {
    const answer = await this.twice("host.join", () => this.env.USERS.get(this.env.USERS.idFromName(user)).joined(hostId));
    const refusal = notJoined(answer);
    if (refusal) await (await this.forget(user))?.closed;
    else if (fresh) this.accountChanged(user, hostId);
    return refusal;
  }

  /**
   * Registers this host under `user`, whose session token hashes to `tokenHash`. `body.jwk` must
   * be the key the host id names, and `body.signature` its signature of [`registerMessage`], so
   * nobody registers a key they don't hold. A host registered to another user moves, and its
   * connections close, unless that would take it back to development after its move (PLX-1465).
   */
  async register(
    user: string,
    body: unknown,
    tokenHash: string,
  ): Promise<Refusal | Registered> {
    const { hostId, jwk, name, signature } = (body ?? {}) as Record<string, unknown>;
    if (typeof hostId !== "string" || !isHostJwk(jwk) || typeof signature !== "string")
      return { status: 400, error: "invalid_request" };
    if ((await thumbprint(jwk)) !== hostId) return { status: 400, error: "wrong_key" };
    if (!(await verifyEs256(jwk, signature, registerMessage(hostId, tokenHash))))
      return { status: 401, error: "bad_signature" };
    // Only the key's holder counts against it, so nobody else can use up its registrations.
    if (!this.limits.allow("register", LIMITS.register))
      return { status: 429, error: "rate_limited" };
    return this.inTurn(async () => {
      const before = await this.owner();
      if (before && backToDevelopment(before.user, user)) return { status: 409, error: "moved_to_production" };
      if (before && before.user !== user) {
        this.closeHost(4409, "moved to another user");
        await this.closeStreams(hostId, 4409, "moved to another user");
        this.tickets.clear();
        // The host no longer counts against its old user's slots, and has left their account.
        await this.env.USERS.get(this.env.USERS.idFromName(before.user)).left(hostId);
        this.accountChanged(before.user, hostId);
      }
      const clean = typeof name === "string" ? name.replace(/\p{Cc}/gu, "").trim().slice(0, 64) : "";
      await this.ctx.storage.put<Owner>("owner", { user, hostId, jwk, name: clean });
      return (await this.join(user, hostId, before?.user !== user)) ?? { hostId, name: clean, listed: true };
    });
  }

  /**
   * Moves this host from `from` to `user` (PLX-1465), whose tokens and the host key's signature
   * `moveHost` checked. Its connections, streams, held webhooks, and counters stay. A host already
   * `user`'s answers as moved, and one the relay doesn't know registers under `user`.
   */
  async move(from: string, user: string, hostId: string, jwk: HostJwk, name: string): Promise<Refusal | Registered> {
    return this.inTurn(async () => {
      const owner = await this.owner();
      if (owner && owner.user !== from && owner.user !== user) return { status: 409, error: "not_owner" };
      if (owner && backToDevelopment(owner.user, user)) return { status: 409, error: "moved_to_production" };
      this.tickets.clear();
      const kept = owner?.name ?? name.replace(/\p{Cc}/gu, "").trim().slice(0, 64);
      await this.ctx.storage.put<Owner>("owner", { user, hostId, jwk, name: kept });
      return (await this.join(user, hostId, owner?.user !== user)) ?? { hostId, name: kept, listed: true };
    });
  }

  /**
   * Removes this host, when it is `user`'s, as [`forget`] does, for their deleted account
   * (PLX-1612), which keeps its own list. False when it isn't theirs. Waits for its streams to close
   * only with `wait`: during a deploy, a Worker from before PLX-1612 calls this for a Remove, without
   * it, and takes the host off the account's list once this answers.
   */
  async unregister(user: string, wait = false): Promise<boolean> {
    const gone = await this.inTurn(() => this.forget(user));
    if (wait) await gone?.closed;
    else if (gone) this.ctx.waitUntil(gone.closed);
    return !!gone;
  }

  /**
   * Removes this host, `hostId`, when it is `user`'s, at their word. It leaves their account's list
   * either way: a host that's gone, or moved to another user, isn't theirs, and a Remove after the
   * relay lost its data still holds. That comes before the wait for its streams to close, so a
   * registration that comes during the wait stays on the list. False when it isn't theirs.
   */
  async remove(user: string, hostId: string): Promise<boolean> {
    const gone = await this.inTurn(async () => {
      const gone = await this.forget(user);
      await this.env.USERS.get(this.env.USERS.idFromName(user)).left(hostId);
      this.accountChanged(user, hostId);
      return gone;
    });
    await gone?.closed;
    return !!gone;
  }

  /**
   * Closes this host's connections, when it is `user`'s, and forgets its registration, webhook
   * list, guest links, held webhooks, and traffic. Its key can register again. Null when it isn't
   * theirs, else `closed`, which its streams' closes settle.
   *
   * Storage goes first, with nothing awaited before it but reads of it, so nothing comes in on the
   * registration while the streams close (PLX-1612). A stream whose close fails ends at its next
   * [`report`].
   */
  private async forget(user: string): Promise<{ closed: Promise<void> } | null> {
    const owner = await this.owner();
    if (owner?.user !== user) return null;
    const streams = await this.streams();
    this.removals += 1;
    this.closeHost(4410, "removed");
    this.tickets.clear();
    this.traffic = undefined;
    this.proof = undefined;
    await Promise.all([this.ctx.storage.deleteAlarm(), this.ctx.storage.deleteAll()]);
    // Pending arms own their eventual close, after arm has finished.
    const armed = Object.keys(streams).filter((id) => !streams[id]!.pending);
    return { closed: this.closeObjects(owner.hostId, 4410, "removed", armed) };
  }

  /**
   * The host as `user` sees it in their list, or null when it isn't theirs. `usage` is what clients
   * warn from: past `limit`, [`admit`] answers `daily_limit` until `resetsAt`, in ms since the epoch.
   * Its `bytes` are what streams reported, so they can be short by under [`REPORT_BYTES`] per open
   * stream, for at most [`REPORT_AFTER`]. Asking each stream's object would wake it on every list.
   * `watcher` is the plxd that asks for its app, one of `user`'s, which then hears when this changes.
   */
  async status(user: string, watcher?: string) {
    const owner = await this.owner();
    if (owner?.user !== user) return null;
    if (watcher && watcher !== owner.hostId) await this.watched(watcher);
    const { day, bytes } = await this.today();
    const usage = { bytes, limit: MAX_DAILY_BYTES, resetsAt: Date.parse(day) + DAY_MS };
    return { hostId: owner.hostId, name: owner.name, online: this.heard(), usage };
  }

  /**
   * The user of this host, when `signature` is its key's over [`peerMessage`] for `route` at `at`,
   * within [`PROOF_PAST`] and [`PROOF_FUTURE`] of the relay's clock (0101). A proof may be used
   * again until it's stale, since a plxd opens several streams at once and each only reaches the
   * target's pinned TLS. A signed proof at the wrong time answers the relay's clock, as
   * [`hostSocket`] does.
   */
  async provePeer(route: string, at: string, signature: string): Promise<Refusal | { user: string }> {
    const owner = await this.owner();
    if (!owner) return { status: 401, error: "unauthorized" };
    const time = Number(at);
    const signed =
      /^\d{1,15}$/.test(at) &&
      (await verifyEs256(owner.jwk, signature, peerMessage(owner.hostId, route, time)));
    if (!signed) return { status: 401, error: "unauthorized" };
    const now = Date.now();
    if (time < now - PROOF_PAST || time > now + PROOF_FUTURE)
      return { status: 401, error: "clock_skew", now };
    return { user: owner.user };
  }

  /** Whether `user` may open a stream to this host now, which counts against `LIMITS.opens`. A
   *  request counted here may wait for plxd to reconnect ([`reachHost`]). */
  protected async admit(user: string): Promise<Refusal | null> {
    const owner = await this.owner();
    // Another user's host looks the same as no host.
    if (owner?.user !== user) return { status: 404, error: "not_found" };
    if (!this.limits.allow("opens", LIMITS.opens)) return { status: 429, error: "rate_limited" };
    if (!(await this.reachHost())) return { status: 503, error: "host_offline" };
    if (!(await this.count(0))) return { status: 429, error: "daily_limit" };
    return null;
  }

  /**
   * A stream for a client of `user`, signed in with a Clerk token the Worker checked (0091): the
   * spare plxd keeps when there is one, so plxd isn't asked first, else a new one plxd is asked to
   * join. The Worker then brings the client's WebSocket to the stream's object.
   */
  async open(user: string, timed = false): Promise<Refusal | { stream: string; timing?: { admitMs: number; takeMs: number; spare: boolean } }> {
    const start = performance.now();
    const refused = await this.admit(user);
    if (refused) return refused;
    const admitted = performance.now();
    const taken = await this.take(user, timed);
    if ("error" in taken || !timed) return taken;
    return { stream: taken.stream, timing: { admitMs: admitted - start, takeMs: performance.now() - admitted, spare: taken.spare === true } };
  }

  /** Answers at once and does nothing: a timed connect measures the trip here and back with it,
   *  after [`open`] admitted it (PLX-1493). */
  async hop() {}

  /**
   * Another stream for a client whose stream, which [`open`] or [`redeem`] just answered, already
   * has a client: the spare's claim was lost when this object reset after the claim's answer left
   * (PLX-1506). The claim that handed it out again already marked it taken, so it's no longer
   * offered and stays counted until it ends, and the client takes another. With no spare left,
   * that's a new stream, whose confirmed reservation also saves that claim. Only the Worker calls
   * this, after the stream refused.
   */
  async retake(timed = false): Promise<Refusal | { stream: string }> {
    const owner = await this.owner();
    if (!owner) return { status: 404, error: "not_found" };
    if (!this.host()) return { status: 503, error: "host_offline" };
    return this.take(owner.user, timed);
  }

  /**
   * A ticket for one stream to this host, for its own user only. Clients from before 0091, plxd's
   * own connection check, which asks over its control socket (PLX-1356), and the hosted browser
   * client (0108), whose stream is marked `hosted`.
   */
  async ticket(user: string, hosted = false): Promise<Refusal | { ticket: string }> {
    const refused = await this.admit(user);
    if (refused) return refused;
    return this.issue(user, hosted ? { client: "hosted" } : undefined);
  }

  /** A new ticket for `user`'s stream with `mark`, after its checks. */
  private issue(user: string, mark?: Mark) {
    const now = Date.now();
    for (const [key, ticket] of this.tickets) if (ticket.expires < now) this.tickets.delete(key);
    const ticket = randomToken();
    this.tickets.set(ticket, { user, expires: now + TICKET_LIFETIME, ...(mark ? { mark } : {}) });
    return { ticket };
  }

  /** plxd's guest link `link`, while it's live: listed on plxd's current control socket and not
   *  past its expiry. */
  private async liveGuest(link: string) {
    const found = ((await this.ctx.storage.get<Guests>("guests")) ?? {})[link];
    return found && found.expires > Date.now() ? found : undefined;
  }

  /** Guests' bytes this UTC day, which start again from nothing at 00:00 UTC. */
  private async guestToday(): Promise<GuestTraffic> {
    const day = new Date().toISOString().slice(0, 10);
    const saved = await this.ctx.storage.get<GuestTraffic>("guestTraffic");
    return saved?.day === day ? saved : { day, bytes: 0, links: {} };
  }

  /**
   * A ticket for a stream marked as guest link `link`'s (0108), for the holder of its relay pass,
   * whose SHA-256 in hex is `passHash`. The Worker counted the request against the anonymous limit
   * first. Then the pass and its expiry, plxd being online, the guests' budgets, and last the host's
   * own opens and day, so a guest the guests' budgets refuse spends none of the owner's.
   */
  async guestTicket(link: string, passHash: string): Promise<Refusal | { ticket: string }> {
    const found = await this.liveGuest(link);
    const owner = await this.owner();
    // A wrong pass, an ended link, and an unknown one answer alike.
    if (!found || !same(passHash, found.pass) || !owner) return { status: 401, error: "unauthorized" };
    if (!(await this.reachHost())) return { status: 503, error: "host_offline" };
    if (!this.limits.allow(`guest:${link}`, GUEST_LIMITS.linkTickets) || !this.limits.allow("guests", GUEST_LIMITS.opens))
      return { status: 429, error: "rate_limited" };
    const traffic = await this.guestToday();
    if (traffic.bytes > GUEST_LIMITS.bytes || (traffic.links[link] ?? 0) > GUEST_LIMITS.linkBytes)
      return { status: 429, error: "daily_limit" };
    if (!guestRoom(await this.streams(), link)) return { status: 429, error: "too_many_streams" };
    if (!this.limits.allow("opens", LIMITS.opens)) return { status: 429, error: "rate_limited" };
    if (!(await this.count(0))) return { status: 429, error: "daily_limit" };
    return this.issue(owner.user, { guest: link });
  }

  /**
   * The stream a ticket opens, once: as [`open`] answers, counted when the ticket was issued. A
   * marked ticket's (0108) is always a new stream with its mark, never the spare, which plxd joined
   * before any client existed, and answers `marked`. A guest's opens only while its link is live.
   */
  async redeem(ticket: string): Promise<Refusal | { stream: string; marked?: true }> {
    const found = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    const owner = await this.owner();
    if (!found || found.expires < Date.now() || found.user !== owner?.user)
      return { status: 401, error: "unauthorized" };
    const mark = found.mark;
    if (mark && "guest" in mark && !(await this.liveGuest(mark.guest)))
      return { status: 401, error: "unauthorized" };
    if (!(await this.reachHost())) return { status: 503, error: "host_offline" };
    if (!mark) return this.take(found.user);
    const made = await this.newStream(found.user, false, false, mark);
    return "error" in made ? made : { ...made, marked: true };
  }

  /** The spare stream, else a new one within [`MAX_STREAMS`]. */
  private async take(user: string, timed = false): Promise<Refusal | { stream: string; spare?: boolean }> {
    const taken = await this.ctx.blockConcurrencyWhile(async () => {
      const owner = await this.owner();
      if (owner?.user !== user) return { status: 404, error: "not_found" } as Refusal;
      const streams = await this.streams();
      const spare = Object.keys(streams).find((id) => streams[id]?.spare && !streams[id]?.pending);
      if (spare) {
        streams[spare] = {};
        // The answer doesn't wait for this write's confirmation (PLX-1506). The next open reads it
        // at once. If it's lost, this object resets with the stream still a spare while its client
        // joins: the stream refuses a second client, which [`retake`]s, and plxd's next `spare`
        // request keeps it counted.
        await this.ctx.storage.put<Streams>("streams", streams, { allowUnconfirmed: true });
        return { spare, owner };
      }
      return null;
    });
    if (taken && "error" in taken) return taken;
    if (taken) {
      const { spare, owner } = taken;
      // This object's lifetime, not the Worker's request, owns cleanup. A late notification must
      // not re-arm a joined stream.
      const notification = this.streamObject(owner.hostId, spare)?.taken(Date.now() + JOIN_TIMEOUT, timed);
      if (notification) this.ctx.waitUntil(notification.catch((error) => logError("host.take", this.context(), error)));
      return { stream: spare, ...(timed ? { spare: true } : {}) };
    }
    return this.newStream(user, false);
  }

  /**
   * A stream's report of the bytes it carried since its last, and whether it closed, which frees
   * its place. Answers whether the host's day has room, and for the stream of guest link `guest`,
   * which it was armed with, its link's and the guests' too (0108). When the host's doesn't, every
   * stream closes. When a guest share's doesn't, only that share's streams do. A removed host's
   * stream closes as removed, and nothing is counted for it (PLX-1612).
   */
  async report(stream: string, bytes: number, closed: boolean, guest?: string): Promise<boolean> {
    if (closed) await this.forgetStream(stream);
    const owner = await this.owner();
    if (!owner) {
      // Its close failed when the host was removed. The host id matters only to a stream from
      // before PLX-1358, and none is left open.
      if (!closed) await this.closeObjects("", 4410, "removed", [stream]);
      return false;
    }
    if (!(await this.count(bytes))) {
      await this.closeStreams(owner.hostId, 4429, "daily limit");
      return false;
    }
    return guest === undefined || this.countGuest(guest, bytes);
  }

  /** Adds `bytes` to guest link `link`'s day and the guests', and closes that share's streams
   *  when it's past its budget. Answers whether the link's stream goes on. */
  private async countGuest(link: string, bytes: number): Promise<boolean> {
    const traffic = await this.guestToday();
    if (bytes > 0) {
      traffic.bytes += bytes;
      traffic.links[link] = (traffic.links[link] ?? 0) + bytes;
      await this.ctx.storage.put("guestTraffic", traffic);
    }
    const all = traffic.bytes > GUEST_LIMITS.bytes;
    if (!all && (traffic.links[link] ?? 0) <= GUEST_LIMITS.linkBytes) return true;
    const streams = await this.streams();
    const closing = Object.keys(streams).filter((id) => {
      const other = streams[id]!.mark;
      return other && "guest" in other && (all || other.guest === link);
    });
    const owner = await this.owner();
    if (owner) await this.closeStreams(owner.hostId, 4429, "guest daily limit", closing);
    return false;
  }

  /** plxd's control socket. Clients' streams go to their own objects, through the Worker. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return json(426, { error: "upgrade_required" });
    return logged(
      "host.fetch",
      () => this.context(),
      () =>
        this.hostSocket(
          request.headers.get(PROOF_HEADER) ?? "",
          request.headers.get(STREAMS_HEADER),
          request.headers.get(MINTED_HEADER)?.split(",") ?? [],
        ),
    );
  }

  /**
   * plxd's control socket, opened with its proof: the time in milliseconds, signed with the host
   * key. The relay takes it only within [`PROOF_PAST`] and [`PROOF_FUTURE`] of its own clock and
   * newer than the last one it took, so a proof works once. No socket opens without one, so
   * strangers who know the host id, which is in every webhook URL, have nothing to hold open or
   * push out. `held` lists the streams plxd still holds, for [`settleStreams`]. `minted` are stream
   * ids the Worker made for the first spare and its standby (PLX-1623).
   */
  private async hostSocket(proof: string, held: string | null, minted: string[]) {
    const { removals } = this;
    const owner = await this.owner();
    if (!owner) return json(404, { error: "not_registered" });
    const [at = "", signature = ""] = proof.split(".");
    const time = Number(at);
    const last = (await this.ctx.storage.get<number>("lastProof")) ?? 0;
    const signed =
      /^\d{1,15}$/.test(at) &&
      (await verifyEs256(owner.jwk, signature, hostMessage(owner.hostId, time)));
    if (!signed) return json(401, { error: "unauthorized" });
    // A signed proof at the wrong time: the relay's clock, so plxd corrects for its own and retries.
    const now = Date.now();
    if (time < now - PROOF_PAST || time > now + PROOF_FUTURE || time <= last) {
      const relayTime = Math.max(now, last + 1);
      // In a header too, which arrives with the status line however the body is split.
      return json(401, { error: "clock_skew", now: relayTime }, { [TIME_HEADER]: String(relayTime) });
    }
    if (!this.limits.allow("hostConnect", LIMITS.hostConnect))
      return json(429, { error: "rate_limited" }, { "retry-after": "60" });
    // A host object with no `minted` yet saved its standby before PLX-1623, with an id it minted
    // itself, so that standby goes, in the same write.
    const before = (await this.ctx.storage.get<string[]>("minted")) === undefined;
    // The last socket's guest links go with it, and this one sends its own (0108).
    const guests = (await this.ctx.storage.get<Guests>("guests")) !== undefined;
    const queued = await this.queueMinted(minted);
    // Removed while its signature was checked (PLX-1612).
    if (this.removals !== removals) return json(404, { error: "not_registered" });
    // No await between them, so Cloudflare writes them at once.
    await Promise.all([
      // plxd may have moved. Let its next successful join warm an id from its new edge.
      this.ctx.storage.put({ lastProof: time, minted: queued, clientStandby: null }),
      before ? this.ctx.storage.delete("standby") : undefined,
      guests ? this.ctx.storage.delete("guests") : undefined,
    ]);
    // From here no older socket is plxd's, even one that still reads open (PLX-1641).
    this.proof = time;
    // Whether the relay still thinks the last connection is alive: see `log.ts`.
    const openBefore = this.ctx
      .getWebSockets("host")
      .filter((ws) => ws.readyState === WebSocket.OPEN).length;
    // After a silent drop the relay saw no close, so plxd left now, as far as a connect arriving
    // while the streams settle knows: it waits for this socket instead of answering 503.
    this.hostLeft = Date.now();
    this.closeHost(4409, "replaced");
    const { kept, again } = await this.settleStreams(owner.hostId, held);
    // Removed while its streams settled, which left no registration for a socket to be plxd's.
    if (this.removals !== removals) return json(404, { error: "not_registered" });
    const [client, server] = Object.values(new WebSocketPair());
    // The second tag names the host in this socket's log lines, with no storage read to fail. The
    // third is its proof, which marks it as plxd's current socket while it's the last (PLX-1641).
    this.ctx.acceptWebSocket(server!, ["host", short(owner.hostId), proofTag(time)]);
    // When it opened, for [`heard`] until plxd's first ping. It outlives hibernation.
    server!.serializeAttachment(Date.now());
    logEvent("host_connected", {
      ...this.context(server!),
      open_before: openBefore,
      streams_kept: kept,
      streams_announced: again.length,
      since_last_ms: last ? now - last : null,
    });
    // `check` says this relay answers plxd's connection check, which an older one ignores, and
    // `turn` that it hands out TURN credentials.
    server!.send(JSON.stringify({ t: "ready", check: true, ...(turnReady(this.env) ? { turn: true } : {}) }));
    for (const { id, mark } of again)
      this.ctx.waitUntil(
        logged(
          "host.announce",
          () => this.context(),
          () => this.announce(owner, id, server!, time, false, false, mark),
        ),
      );
    for (const arrived of this.arrivals) arrived();
    // Even when the list never had it offline: it may have been read as offline just now, or while
    // plxd slept, and one that woke pings before it reconnects.
    this.listChanged();
    this.ctx.waitUntil(
      logged(
        "host.deliverHeld",
        () => this.context(),
        () => this.deliverHeld(),
      ),
    );
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    return logged(
      "host.webSocketMessage",
      () => this.context(ws),
      () => this.fromHost(message, ws),
    );
  }

  /**
   * A removal statement from another of `user`'s hosts, for plxd here, if this host is theirs and
   * online. plxd checks it, since the relay can't vouch for it, and nothing is kept for an offline
   * host, which catches up from a client (0091).
   */
  async tellRemoved(user: string, statement: string) {
    const owner = await this.owner();
    if (owner?.user === user) this.host()?.send(JSON.stringify({ t: "removed", statement }));
  }

  /** A message from plxd's control socket: a webhook's answer, its webhook URLs, a push, a request
   *  for a spare stream, word that plxd's end of a stream is gone, a device's removal for its user's
   *  other hosts, or its connection check. Only from plxd's current control socket (PLX-1641):
   *  one it replaced may still have frames in flight, such as a guest list the new one withdrew,
   *  and may even read open. A webhook answer lost that way is held and retried, as a slow one is. */
  private async fromHost(message: string | ArrayBuffer, ws: WebSocket) {
    if (!this.current(ws)) return;
    const parsed = typeof message === "string" ? parse(message) : undefined;
    if (parsed?.t === "hook" && typeof parsed.id === "string") {
      const status = typeof parsed.status === "number" ? parsed.status : 502;
      this.waiting.get(parsed.id)?.({ status, body: parsed.body ?? null });
    } else if (parsed?.t === "hooks" && Array.isArray(parsed.keys)) {
      // The webhook URLs plxd serves, by key. Any other URL is a 404 that costs nothing.
      const keys = parsed.keys
        .filter((key): key is string => typeof key === "string" && key.length === 43)
        .slice(0, MAX_HOOK_URLS)
        .sort();
      const before = (await this.ctx.storage.get<string[]>("hooks")) ?? [];
      if (keys.join() !== before.join()) await this.ctx.storage.put("hooks", keys);
    } else if (parsed?.t === "guests" && Array.isArray(parsed.links)) {
      // plxd's live guest links (0108), which replace the last list: a link missing from it is
      // withdrawn. At most GUEST_LIMITS.links, each kept until its expiry, given in seconds. Like
      // every frame here, only from the current control socket, so a list still in flight on a
      // replaced one can't bring back a link the new one withdrew.
      const now = Date.now();
      const guests: Guests = {};
      for (const entry of parsed.links as unknown[]) {
        if (Object.keys(guests).length >= GUEST_LIMITS.links) break;
        const { link, pass, expires } = (entry ?? {}) as Record<string, unknown>;
        if (typeof link !== "string" || !LINK_ID.test(link) || typeof pass !== "string" || !/^[0-9a-f]{64}$/.test(pass))
          continue;
        if (typeof expires !== "number" || !(expires * 1000 > now)) continue;
        guests[link] = { pass, expires: expires * 1000 };
      }
      await this.ctx.storage.put("guests", guests);
    } else if (parsed?.t === "push") {
      const { run, state, sealed, guest } = parsed;
      const valid =
        typeof run === "string" &&
        run.length <= 64 &&
        typeof state === "string" &&
        ["needsYou", "done", "failed"].includes(state);
      const owner = await this.owner();
      if (!valid || !owner || !this.limits.allow("pushes", LIMITS.pushes)) return;
      const account = this.env.USERS.get(this.env.USERS.idFromName(owner.user));
      // A `sealed` past the cap is dropped, and the push goes with the fixed text.
      const carried = typeof sealed === "string" && sealed.length <= MAX_SEALED ? sealed : undefined;
      await account.push(owner.hostId, run, state as Notification["state"], carried, guest === true);
    } else if (parsed?.t === "spare") {
      // plxd asks once its spare was taken or ended, so a spare still listed is no longer offered.
      // One whose claim was lost in a reset has its client (PLX-1506), and stays counted until it
      // ends. Any other is gone.
      const owner = await this.owner();
      if (!owner || !this.limits.allow("spares", LIMITS.spares)) return;
      const listed = await this.ctx.blockConcurrencyWhile(async () => {
        const streams = await this.streams();
        const listed: string[] = [];
        for (const id of Object.keys(streams)) {
          if (!streams[id]?.spare) continue;
          if (streams[id].pending) delete streams[id];
          else {
            streams[id] = {};
            listed.push(id);
          }
        }
        await this.ctx.storage.put<Streams>("streams", streams);
        return listed;
      });
      if (listed.length) {
        const joined = await Promise.all(
          listed.map((id) =>
            this.streamObject(owner.hostId, id)
              ?.clientJoined()
              .catch((error) => {
                logError("host.spare", this.context(), error);
                return false;
              }),
          ),
        );
        const ended = listed.filter((_, index) => !joined[index]);
        for (const id of ended) await this.forgetStream(id);
      }
      await this.newStream(owner.user, true);
    } else if (parsed?.t === "gone" && typeof parsed.stream === "string") {
      // plxd says this whenever a stream ends, so it's usually already forgotten. Only an id in
      // this host's own record counts, so the message can't reach another host's stream.
      const owner = await this.owner();
      const streams = await this.streams();
      if (streams[parsed.stream]?.pending) {
        await this.forgetStream(parsed.stream);
      } else if (owner && Object.hasOwn(streams, parsed.stream))
        await this.streamObject(owner.hostId, parsed.stream)
          ?.hostGone()
          .catch((error) => logError("host.gone", this.context(), error));
    } else if (parsed?.t === "removed" && typeof parsed.statement === "string") {
      const statement = parsed.statement;
      const owner = await this.owner();
      if (!owner || statement.length > MAX_REMOVAL || !this.limits.allow("removals", LIMITS.removals))
        return;
      const account = this.env.USERS.get(this.env.USERS.idFromName(owner.user));
      const others = (await account.hosts()).filter((id) => id !== owner.hostId);
      await Promise.all(
        others.map((id) =>
          this.env.HOSTS.get(this.env.HOSTS.idFromName(id))
            .tellRemoved(owner.user, statement)
            .catch((error) => logError("host.tellRemoved", this.context(), error)),
        ),
      );
    } else if (parsed?.t === "check") {
      // plxd's connection check (PLX-1356): a ticket for a stream back to itself, as its owner's
      // client would get one. This socket already proved the host's key, and plxd opens the stream
      // the way a client does, so the check crosses the same path.
      const owner = await this.owner();
      if (!owner) return;
      const answer = await this.ticket(owner.user);
      const reply = "error" in answer ? { error: answer.error } : answer;
      this.host()?.send(JSON.stringify({ t: "check", ...reply }));
    } else if (parsed?.t === "turn" && typeof parsed.stream === "string") {
      const answer = await this.turn(parsed.stream);
      // Only to the socket that asked, which proved the host's key. Another stays without.
      if (this.current(ws)) ws.send(JSON.stringify({ t: "turn", stream: parsed.stream, ...answer }));
    }
  }

  /**
   * A TURN credential for the session on `stream` (0118), or why there is none. plxd asks only for a
   * session it approved for a direct path, which the relay can't see. What the relay can check is
   * that the stream is this host's own, open, and neither the hosted client's nor a guest's, so both
   * its ends are the owner's devices.
   */
  private async turn(stream: string): Promise<TurnCredential | { error: string }> {
    const refused = (error: string) => {
      logEvent("turn_refused", { ...this.context(), error });
      return { error };
    };
    const owner = await this.owner();
    if (!owner || !turnReady(this.env)) return { error: "unavailable" };
    const streams = await this.streams();
    const open = Object.hasOwn(streams, stream) ? streams[stream] : undefined;
    if (!open || open.pending || open.mark) return refused("not_found");
    if (!this.limits.allow("turns", LIMITS.turns)) return refused("rate_limited");
    const account = this.env.USERS.idFromName(owner.user);
    if (await this.env.USERS.get(account).deleted()) return refused("unavailable");
    // Read again after the wait: the meter takes a session that isn't here for one that is over, and
    // gives its credential to this one.
    const others = Object.keys(await this.streams()).filter((id) => id !== stream);
    const answer = await turnMeter(this.env).issue(account.toString(), owner.hostId, stream, others);
    return "error" in answer ? refused(answer.error) : answer;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, clean: boolean) {
    // Only the relay closes this socket with a 4xxx code, which plxd echoes back.
    const by = code >= 4000 ? "relay" : "peer";
    logEvent("socket_closed", { ...this.context(ws), by, code, reason: scrub(reason), clean });
    await this.finishClose(ws);
  }

  async webSocketError(ws: WebSocket, error: unknown) {
    logError("host.webSocketError", this.context(ws), error);
    await this.finishClose(ws);
  }

  /** Completes the closing handshake the other end started, and notes when plxd left. plxd's
   *  guest links go with the socket that sent them (0108), unless a newer one replaced it. */
  private async finishClose(ws: WebSocket) {
    this.hostLeft = Date.now();
    if (this.latest(ws)) this.listChanged();
    try {
      ws.close(1000, "closed");
    } catch {
      // Already closed.
    }
    if (!this.host() && (await this.ctx.storage.get<Guests>("guests")) !== undefined)
      await this.ctx.storage.delete("guests");
  }

  /**
   * Whether a webhook to `<hookId>/<token>` may go on to [`hook`], before the Worker reads its
   * body. Only URLs plxd listed may: any other is a 404 that neither counts against a budget nor
   * is held. Then one budget per URL, and one for the host.
   */
  async admitHook(hookId: string, token: string): Promise<Refusal | null> {
    const key = await hookKey(hookId, token);
    const listed = (await this.ctx.storage.get<string[]>("hooks")) ?? [];
    if (!hookId || !token || !listed.includes(key)) return { status: 404, error: "hook_not_found" };
    const allowed =
      this.limits.allow(`hook:${key}`, LIMITS.hookUrl) && this.limits.allow("hooks", LIMITS.hooks);
    return allowed ? null : { status: 429, error: "rate_limited" };
  }

  /**
   * An admitted webhook, as the Worker read it: sent to plxd with its raw body and headers, so
   * plxd checks its token and signature itself, or held while plxd is away. Answers what the
   * sender gets.
   */
  async hook(
    hookId: string,
    request: { method: string; path: string; headers: Record<string, string> },
    body: Uint8Array,
  ): Promise<HookReply> {
    const head = { id: crypto.randomUUID(), ...request };
    const online = !!this.host();
    const reply = await this.send(head, body);
    if (reply) return reply;
    // plxd didn't answer in time: tried again soon, while it stays connected.
    return this.hold(hookId, head, body, online ? Date.now() + FIRST_RETRY : 0);
  }

  /** Sends a webhook to plxd and waits for its answer. Null when plxd is away or too slow. */
  private send(head: { id: string }, body: Uint8Array): Promise<HookReply | null> {
    const host = this.host();
    if (!host) return Promise.resolve(null);
    // A binary frame: the head's JSON length (u32, big-endian), the head, then the raw body.
    const encoded = new TextEncoder().encode(JSON.stringify({ t: "hook", ...head }));
    const frame = new Uint8Array(4 + encoded.byteLength + body.byteLength);
    new DataView(frame.buffer).setUint32(0, encoded.byteLength);
    frame.set(encoded, 4);
    frame.set(body, 4 + encoded.byteLength);
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(null), HOOK_TIMEOUT);
      const done = (reply: HookReply | null) => {
        clearTimeout(timer);
        this.waiting.delete(head.id);
        resolve(reply);
      };
      this.waiting.set(head.id, done);
      try {
        host.send(frame);
      } catch (error) {
        logError("host.send", this.context(host), error);
        done(null);
      }
    });
  }

  /** Keeps a webhook for plxd's return, within T3's limits, first tried at `retryAt` if set. None for
   *  a host removed since [`admitHook`], which has no proof (PLX-1612). */
  private async hold(
    hookId: string,
    head: { id: string },
    body: Uint8Array,
    retryAt: number,
  ): Promise<HookReply> {
    if (this.proof === undefined) return { status: 404, body: { error: "hook_not_found" } };
    const sql = this.held();
    const totals = sql
      .exec<{ count: number; bytes: number | null }>(
        "SELECT count(*) AS count, sum(size) AS bytes FROM held",
      )
      .one();
    const perHook = sql
      .exec<{ count: number }>("SELECT count(*) AS count FROM held WHERE hook = ?", hookId)
      .one().count;
    const full =
      totals.count >= MAX_HELD ||
      (totals.bytes ?? 0) + body.byteLength > MAX_HELD_BYTES ||
      perHook >= MAX_HELD_PER_HOOK;
    if (full) return { status: 503, body: { error: "inbox_full" } };
    sql.exec(
      "INSERT INTO held (id, received, hook, size, head, body, retry_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      head.id,
      Date.now(),
      hookId,
      body.byteLength,
      JSON.stringify(head),
      body,
      retryAt,
    );
    await this.schedule();
    return { status: 202, body: { queued: true } };
  }

  /**
   * Sends the held webhooks that are due to plxd, oldest first. One plxd took (2xx, or a 4xx
   * other than 429) is deleted. One it couldn't take (429, 5xx, or no answer in time) is tried
   * again with backoff, and holds back the rest of its hook so they keep their order. Its
   * delivery id keeps a retry from firing twice.
   */
  private async deliverHeld() {
    if (this.delivering) return;
    this.delivering = true;
    const { removals } = this;
    try {
      const sql = this.held();
      const rows = sql
        .exec<{ id: string; hook: string; retry_at: number }>(
          "SELECT id, hook, retry_at FROM held ORDER BY received",
        )
        .toArray();
      const blocked = new Set<string>();
      for (const { id, hook, retry_at } of rows) {
        if (blocked.has(hook)) continue;
        if (retry_at > Date.now()) {
          blocked.add(hook);
          continue;
        }
        const row = sql
          .exec<{ head: string; body: ArrayBuffer; attempts: number }>(
            "SELECT head, body, attempts FROM held WHERE id = ?",
            id,
          )
          .toArray()[0];
        if (!row) continue;
        const reply = await this.send(JSON.parse(row.head), new Uint8Array(row.body));
        // Removed meanwhile, and the held webhooks with it.
        if (this.removals !== removals) return;
        if (reply && reply.status !== 429 && reply.status < 500) {
          sql.exec("DELETE FROM held WHERE id = ?", id);
          continue;
        }
        // plxd left: the rest wait for it to reconnect.
        if (!reply && !this.host()) break;
        blocked.add(hook);
        const attempts = row.attempts + 1;
        const wait = Math.min(FIRST_RETRY * 2 ** (attempts - 1), MAX_RETRY);
        sql.exec(
          "UPDATE held SET attempts = ?, retry_at = ? WHERE id = ?",
          attempts,
          Date.now() + wait,
          id,
        );
      }
    } finally {
      this.delivering = false;
      if (this.removals === removals) await this.schedule();
    }
  }

  /**
   * Wakes at the next retry while plxd is connected, else when the oldest webhook expires. Only
   * each hook's oldest webhook can be retried, since the rest wait behind it, so only those set
   * the retry, and never sooner than [`MIN_ALARM`] from now: each wake is a billed request.
   */
  private async schedule() {
    const next = this.held()
      .exec<{ oldest: number | null; retry: number | null }>(
        `SELECT min(received) AS oldest,
           (SELECT min(retry_at) FROM held AS first WHERE received =
             (SELECT min(received) FROM held AS same WHERE same.hook = first.hook)) AS retry
         FROM held`,
      )
      .one();
    if (next.oldest === null) return this.ctx.storage.deleteAlarm();
    let at = next.oldest + HOOK_LIFETIME;
    if (next.retry !== null && this.host()) at = Math.min(at, next.retry);
    await this.ctx.storage.setAlarm(Math.max(at, Date.now() + MIN_ALARM));
  }

  /** Drops held webhooks older than 24 hours, and retries the due ones while plxd is here. */
  async alarm() {
    return logged(
      "host.alarm",
      () => this.context(),
      async () => {
        if (this.host()) await this.deliverHeld();
        else await this.schedule();
      },
    );
  }
}

/** The tag of a control socket opened with the proof at `at` (PLX-1641). */
const proofTag = (at: number) => `proof:${at}`;

/** Whether `streams` has room for one more of guest link `link`'s: within the guests' streams and
 *  the link's own. Pending ones count. */
function guestRoom(streams: Streams, link: string) {
  const guests = Object.values(streams).flatMap(({ mark }) => (mark && "guest" in mark ? [mark.guest] : []));
  return guests.length < GUEST_LIMITS.streams && guests.filter((id) => id === link).length < GUEST_LIMITS.linkStreams;
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The request's body, null past `max` bytes, or "slow" when it takes over [`BODY_TIMEOUT`]. Stops
 * reading either way.
 */
export async function readCapped(request: Request, max = MAX_HOOK_BYTES): Promise<Uint8Array | null | "slow"> {
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    await request.body?.cancel();
    return null;
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  let timer = 0;
  const late = new Promise<"slow">((resolve) => {
    timer = setTimeout(() => resolve("slow"), BODY_TIMEOUT) as unknown as number;
  });
  const read = async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) return null;
      chunks.push(value);
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return body;
  };
  const body = await Promise.race([read(), late]);
  clearTimeout(timer);
  if (!(body instanceof Uint8Array)) await reader.cancel().catch(() => {});
  return body;
}
