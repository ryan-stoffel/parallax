/**
 * Parallax Relay (PLX-652, decision 0068): reaches a user's plxd from anywhere, forwards its
 * webhooks, and carries its push notifications.
 *
 * - plxd registers its host key under a Clerk user (`POST /v1/hosts`), then keeps one WebSocket
 *   open to the host's Durable Object (`/v1/hosts/<id>/host`), opened with the time signed by
 *   that key.
 * - A client signed in as the same user opens `/v1/hosts/<id>/connect` with its Clerk token in the
 *   `Authorization` header (0091). plxd joins it at `/v1/hosts/<id>/streams/<stream>`, or already
 *   waits there on its spare stream, and the stream's own Durable Object ([`StreamRelay`]) passes
 *   binary frames between the two. The client runs TLS to plxd's pinned certificate inside them
 *   (0065), so the relay carries only ciphertext. Clients from before 0091 get a ticket first
 *   (`POST /v1/hosts/<id>/tickets`) and open `/connect?ticket=<ticket>`. plxd's connection check
 *   gets a ticket to itself over its WebSocket and opens the same URL (PLX-1356).
 * - A plxd reaches another of its user's plxds, with no token, on the same two routes a client
 *   uses to find and open one: `GET /v1/hosts` and `/v1/hosts/<id>/connect` take a proof signed by
 *   its host key in `x-parallax-peer` instead (0101). Both hosts must have one owner.
 * - `/v1/hooks/<id>/<hookId>/<token>` goes to plxd over its WebSocket, or is held while it's away.
 * - A plxd that reads the list for its app (`x-parallax-watch`) hears over its WebSocket when a host
 *   on it joins, leaves, comes online, goes offline, or nears its daily limit (PLX-2016). It hears
 *   only that, and reads the list again.
 * - A plxd's statement that a device is removed goes, unread and unkept, to its user's other online
 *   plxds over their WebSockets, and they check its signature (0091).
 * - A host moves to another account of its user, on another Clerk instance, with
 *   `POST /v1/hosts/<id>/move`, proven by both accounts' tokens and the host key (PLX-1465).
 * - A user removes a host of theirs with `DELETE /v1/hosts/<id>`, which frees its slot and lists it
 *   as `removed` in `GET /v1/hosts` until it registers under them again (PLX-1351).
 * - Mobile devices register for push at `/v1/devices`.
 * - The hosted browser client (0108) lists hosts and gets tickets with `fetch`, answered with CORS
 *   for its origin only, and its token counts on those two routes only. Its tickets open streams
 *   marked `client: "hosted"`.
 * - Clerk's `user.deleted` webhook (`POST /v1/clerk/webhook`) deletes what the relay keeps for that
 *   account and closes its hosts' connections (PLX-1612).
 * - A guest link's holder (0108) gets a ticket with the link's relay pass
 *   (`POST /v1/hosts/<id>/guest-tickets`), checked against the hash plxd sent over its WebSocket,
 *   for a stream marked `guest: <linkId>`, within the guests' own budgets.
 *
 * Every route but the WebSockets plxd opens, the webhooks, Clerk's, a plxd's proof above, and a
 * guest's ticket needs a Clerk session token.
 */
import { allowedUser, list, verifyAccount, verifySession } from "./clerk";
import { decodeBase64url, sha256 } from "./crypto";
import { clerkWebhook } from "./deletion";
import {
  CONTROL_MINTED,
  forwarded,
  HOOK_METHODS,
  type HookReply,
  HostRelay,
  JOIN_MINTED,
  LINK_ID,
  MINTED_HEADER,
  notJoined,
  PEER_HEADER,
  readCapped,
  type Refusal,
  type Registered,
  TIME_HEADER,
  WATCH_HEADER,
} from "./host";
import { logError, logEvent, logged, scrub, short, TRACE_HEADER, traceOf } from "./log";
import { TurnMeter, turnMeter } from "./meter";
import { moveHost } from "./move";
import { streamObject, StreamRelay } from "./stream";
import { turnReady } from "./turn";
import { UserAccount } from "./user";

export { HostRelay, StreamRelay, TurnMeter, UserAccount };

export interface Env {
  HOSTS: DurableObjectNamespace<HostRelay>;
  STREAMS: DurableObjectNamespace<StreamRelay>;
  USERS: DurableObjectNamespace<UserAccount>;
  /** One object, which counts what the UDP relay uses and gives out its credentials (0118). */
  TURN_METER: DurableObjectNamespace<TurnMeter>;
  /** Emails the relay's owner when the UDP relay is nearly full (PLX-2052). */
  TURN_NOTICES?: SendEmail;
  /** Anonymous requests (webhooks and the WebSockets that prove themselves) per address and
   *  host, before they reach a host's object. */
  ANON: RateLimit;
  /** The Clerk instances' issuers, comma-separated: a token's `iss` must be one of them. Two
   *  while accounts move from one instance to another (PLX-1049). Unset, the relay refuses every
   *  token. */
  CLERK_ISSUER?: string;
  /** Where each of those instances publishes its JWKS, comma-separated in the same order. Unset,
   *  each issuer's `/.well-known/jwks.json`. */
  CLERK_JWKS_URL?: string;
  /** The JWKS itself, as JSON, in place of fetching it, for every issuer. Tests and local runs. */
  CLERK_JWKS?: string;
  /** The OAuth applications whose access tokens count, by client id: the desktop app's (0067).
   *  One entry per issuer, comma-separated in `CLERK_ISSUER`'s order, so a token counts only with
   *  its own instance's applications. Several for one instance are separated by spaces. */
  CLERK_CLIENT_IDS?: string;
  /** The hosted browser client's OAuth applications (0108), by client id, in the same form as
   *  `CLERK_CLIENT_IDS`. Their tokens count only on `GET /v1/hosts` and
   *  `POST /v1/hosts/<id>/tickets`, and their tickets open marked streams. Unset accepts none. */
  CLERK_HOSTED_CLIENT_IDS?: string;
  /** The hosted client's origins, comma-separated, the only ones its `fetch` routes answer with
   *  CORS. Unset answers none. */
  HOSTED_CLIENT_ORIGINS?: string;
  /** The origins a browser session token's `azp` may name, comma-separated. Unset accepts no
   *  browser. Native apps' tokens carry no `azp`. */
  CLERK_AUTHORIZED_PARTIES?: string;
  /** The signing secrets of Clerk's webhook endpoints (PLX-1612), `whsec_...`, as a secret. One entry
   *  per issuer, comma-separated in `CLERK_ISSUER`'s order, and blank for an instance with none, so
   *  each deletes only its own instance's accounts. Unset refuses every webhook. */
  CLERK_WEBHOOK_SECRETS?: string;
  /** Set to anything, the relay serves only the Clerk user ids in `ALLOWED_USERS`, and every other
   *  signed-in request gets 403 `user_not_allowed` before any object runs. Unset, as on
   *  production, it serves everyone and ignores `ALLOWED_USERS`. Staging's var (PLX-1495). */
  REQUIRE_ALLOWED_USERS?: string;
  /** Those user ids, comma-separated. Missing or empty lists nobody. Staging's secret. */
  ALLOWED_USERS?: string;
  /** The APNs auth key (.p8, PEM), its key id, and the Apple team id, as secrets. Unset, pushes
   *  only log. */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** The JSON key of a Google service account that may send through FCM in the Firebase project
   *  `dev.parallax.mobile` is in, as a secret. Unset, Android pushes only log. */
  FCM_SERVICE_ACCOUNT?: string;
  /** The id and API token of a Cloudflare Realtime TURN key (0118), as secrets. Without both, plxd
   *  is told there's no UDP relay, and sessions with no direct path stay on their WebSocket. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** The Cloudflare account's id and an API token that may only read its analytics, as secrets, for
   *  what the UDP relay has used (PLX-2008). Without both, there's no UDP relay either. */
  TURN_ACCOUNT_ID?: string;
  TURN_USAGE_TOKEN?: string;
  /** What the UDP relay may carry, both ways together, in GB: for all accounts in any 31 days in a
   *  row, and for one account in a UTC day. Unset, 900 and 0.5 (meter.ts). One that isn't a number
   *  above 0 turns it off. */
  TURN_MONTHLY_GB?: string;
  TURN_DAILY_GB?: string;
  /** In place of both of Cloudflare's APIs, for credentials and for usage. Tests and local runs. */
  TURN_API?: string;
}

/** A host's id: its key's JWK thumbprint, 32 bytes in base64url. */
const HOST_ID = /^[A-Za-z0-9_-]{43}$/;

/**
 * An address as the anonymous limit counts it: an IPv4 address, or an IPv6 address's /64, since
 * one host commonly holds a whole /64.
 */
export function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, "").toLowerCase())
    .join(":");
}

export function json(status: number, body: unknown, headers?: Record<string, string>) {
  return Response.json(body, { status, headers });
}

/** How a client's connect went, for its log line. */
async function outcome(response: Response): Promise<{ status: number; error?: unknown }> {
  const { status } = response;
  if (status === 101) return { status };
  const body = await response.clone().json<{ error?: unknown }>().catch(() => undefined);
  return { status, error: body?.error };
}

/** What a request past a per-minute limit gets. */
const limited = () => json(429, { error: "rate_limited" }, { "retry-after": "60" });

/**
 * `answer`, or `paused` when an object it needs can't be called, since the account reached its
 * spending limit for Durable Objects (PLX-2017). Every request goes through here, and anything else
 * thrown goes on. The status is the 500 these requests got before, not a 503, which an older app or
 * plxd takes to mean that the other computer is offline. Newer ones read the code and keep their own
 * pace, as they do for Cloudflare's own error at its Workers limit.
 */
async function unlessPaused(answer: () => Promise<Response>): Promise<Response> {
  try {
    return await answer();
  } catch (error) {
    // Cloudflare's words: "Exceeded the account's spending cap for Durable Objects."
    if (!/account's spending cap/i.test(String((error as Error | undefined)?.message))) throw error;
    logEvent("paused", {});
    return json(500, { error: "paused" }, { "retry-after": "300" });
  }
}

/**
 * The user of the plxd whose proof this request carries for `route` (0101), or the answer refusing
 * it. Anonymous until its object checks it, so it counts per address and caller first.
 */
async function peerUser(env: Env, request: Request, route: string): Promise<string | Response> {
  const [caller = "", at = "", signature = ""] = (request.headers.get(PEER_HEADER) ?? "").split(".");
  if (!HOST_ID.test(caller)) return json(401, { error: "unauthorized" });
  const address = network(request.headers.get("cf-connecting-ip") ?? "");
  if (!(await env.ANON.limit({ key: `${address}:${caller}` })).success) return limited();
  const proven = await env.HOSTS.get(env.HOSTS.idFromName(caller)).provePeer(route, at, signature);
  if ("user" in proven) return proven.user;
  const { status, error, now } = proven;
  return now === undefined
    ? json(status, { error })
    : json(status, { error, now }, { [TIME_HEADER]: String(now) });
}

/** What `account` refuses a signed-in request with, past its limit or once Clerk deleted its user
 *  (PLX-1612), or null. */
async function refusedBy(account: DurableObjectStub<UserAccount>): Promise<Response | null> {
  const answer = await account.allow(true);
  if (!answer) return limited();
  return answer === "deleted" ? json(401, { error: "unauthorized" }) : null;
}

/** `work`, which goes on when its caller hangs up, so no registration, removal, or deletion stops
 *  half done. */
function outliving(work: Promise<Response>, ctx?: ExecutionContext) {
  ctx?.waitUntil(work.catch(() => {}));
  return work;
}

/**
 * The answer to a registration or move of host `hostId` to `user`, which `change` makes in the
 * host's object, with the account's slot for it as [`UserAccount.reserve`] answered. A refusal gives
 * a reserved slot back. A call that failed may have saved the registration before its answer was
 * lost, so the slot goes back only when the host says it isn't `user`'s.
 */
export async function enroll(
  env: Env,
  user: string,
  hostId: string,
  slot: "reserved" | "owned",
  change: () => Promise<Refusal | Registered>,
): Promise<Response> {
  const account = env.USERS.get(env.USERS.idFromName(user));
  const host = () => env.HOSTS.get(env.HOSTS.idFromName(hostId));
  let result: Refusal | Registered;
  try {
    result = await change();
  } catch (error) {
    if (slot === "reserved" && (await host().status(user).catch(() => undefined)) === null) await account.release(hostId);
    throw error;
  }
  if ("error" in result) {
    if (slot === "reserved") await account.release(hostId);
    return json(result.status, { error: result.error });
  }
  if (!result.listed) {
    // A host's object still on code from before PLX-1612, during a deploy, leaves this to the Worker.
    const refusal = notJoined(await account.joined(hostId));
    if (refusal) {
      await host().unregister(user, true);
      return json(refusal.status, { error: refusal.error });
    }
  }
  return json(200, { hostId: result.hostId, name: result.name });
}

/** `POST /v1/hosts`: registers a host under `user`, the account of `token`. */
async function registerHost(env: Env, request: Request, user: string, token: string): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { hostId?: unknown } | null;
  const hostId = typeof body?.hostId === "string" ? body.hostId : "";
  if (!HOST_ID.test(hostId)) return json(400, { error: "invalid_request" });
  const account = env.USERS.get(env.USERS.idFromName(user));
  // The slot is checked for and taken in one call, so parallel registrations can't overrun it.
  const slot = await account.reserve(hostId);
  if (slot === "full") return json(403, { error: "too_many_hosts" });
  const tokenHash = await sha256(token);
  return enroll(env, user, hostId, slot, async () => env.HOSTS.get(env.HOSTS.idFromName(hostId)).register(user, body, tokenHash));
}

/**
 * `GET /v1/hosts`: the hosts of `user` as their list shows them, or what refuses the request. `watcher`
 * is the plxd that asks for its app (PLX-2016). When it's one of `user`'s, it hears when the list
 * changes, and the answer says so with `watching`.
 */
async function listHosts(env: Env, user: string, watcher?: string | null) {
  const account = env.USERS.get(env.USERS.idFromName(user));
  // One call, since each is billed. An object still on older code during a deploy answers `true`.
  const answer = await account.allow(true, true);
  if (!answer) return limited();
  if (answer === "deleted") return json(401, { error: "unauthorized" });
  const { hosts: ids, removed } =
    answer === true ? { hosts: await account.hosts(), removed: await account.removed() } : answer;
  const watching = watcher && ids.includes(watcher) ? watcher : undefined;
  const hosts = await Promise.all(
    ids.map((hostId) => env.HOSTS.get(env.HOSTS.idFromName(hostId)).status(user, watching)),
  );
  return json(200, { hosts: hosts.filter(Boolean), removed, ...(watching ? { watching: true } : {}) });
}

/** Race the new objects from plxd's data edge (PLX-1781). hostJoined writes nothing. */
function fastest(env: Env, ids: string[]) {
  return Promise.any(ids.map(async (id) => {
    await env.STREAMS.get(env.STREAMS.idFromString(id)).hostJoined();
    return id;
  }));
}

/**
 * A WebSocket to host `hostId`: plxd's control socket goes to the host's object; a client's
 * stream, once the host's object admits it, and plxd's side of a stream, to that stream's object.
 * A client's Clerk token is read only from the `Authorization` header, never the URL. Another
 * plxd's proof stands in for it, and `HostRelay.open` still requires the same owner (0101).
 *
 * `limit` is the anonymous limit's answer, already asked for. Nothing here reaches an object
 * before it allows the request. A client's token is checked while it answers, since neither needs
 * the other (PLX-1493).
 */
async function relayed(
  env: Env,
  request: Request,
  hostId: string,
  action: string,
  stream: string,
  limit: Promise<RateLimitOutcome>,
  ctx?: ExecutionContext,
) {
  const start = performance.now();
  const host = env.HOSTS.get(env.HOSTS.idFromName(hostId));
  // Stream ids are minted here, on plxd's requests, at the edge plxd came in at: a stream whose id
  // the host's object minted while running far from plxd stays slow on plxd's side, wherever the
  // stream object runs (PLX-1623). Never on a client's, which may come in far from plxd. Minting is
  // local and stores nothing.
  const mint = () => env.STREAMS.newUniqueId().toString();
  const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  const ticket = new URL(request.url).searchParams.get("ticket");
  const byToken = action === "connect" && upgrade && ticket === null && !request.headers.has(PEER_HEADER);
  if (!byToken) {
    if (!(await limit).success) return limited();
    if (action === "host") {
      // Set here whatever plxd sent, so only ids this Worker minted reach the object.
      const forwarded = new Request(request);
      forwarded.headers.set(MINTED_HEADER, Array.from({ length: CONTROL_MINTED }, mint).join(","));
      return host.fetch(forwarded);
    }
    if (!upgrade) return json(426, { error: "upgrade_required" });
  }
  if (action === "streams") {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const object = streamObject(env, hostId, stream);
    if (!object) return json(404, { error: "not_found" });
    const url = `https://stream/host?host=${hostId}&token=${encodeURIComponent(token)}`;
    const joined = await object.fetch(url, { headers: { upgrade: "websocket" } });
    // plxd joined one of its streams: ids for the host's next streams, after the 101 goes. A
    // refused join, which anyone can try, adds none.
    if (joined.status === 101 && ctx) {
      const ids = Array.from({ length: JOIN_MINTED }, mint);
      // Refill even if both probes fail. Only reorder after the refill commits.
      const supplied = host.supply(ids);
      ctx.waitUntil(supplied.catch((error) => logError("worker.supply", { host: short(hostId) }, error)));
      ctx.waitUntil(Promise.all([supplied, fastest(env, ids)])
        .then(([, first]) => host.prefer(first))
        .catch(() => {}));
    }
    return joined;
  }
  // Only a successful authenticated client open exposes numeric durations, never logs or IDs.
  const timed = request.headers.get("x-parallax-timing") === "1";
  const times: string[] = [];
  const since = (from: number) => `dur=${(performance.now() - from).toFixed(3)}`;
  const record = (name: string, from: number) => times.push(`${name};${since(from)}`);
  // Stages that overlap others, by name. They go after the older fields, which a plxd from before
  // PLX-1493 reads the first 16 of.
  const beside: Record<string, string> = {};
  let hop: Promise<void> | undefined;
  let opened: Awaited<ReturnType<HostRelay["open"] | HostRelay["redeem"]>>;
  if (ticket !== null) {
    opened = await host.redeem(ticket);
  } else if (request.headers.has(PEER_HEADER)) {
    const user = await peerUser(env, request, `connect/${hostId}`);
    if (user instanceof Response) return user;
    opened = await host.open(user);
  } else {
    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
    // Clerk being down refuses this stream as a bad sign-in does. The account's list tells them apart.
    // `verifySession` refuses the hosted client's token (0108), which opens a stream only through a
    // ticket, so its stream is always marked and never the spare.
    const checked = token
      ? verifySession(env, token, (ms) => (beside.jwks = `dur=${ms.toFixed(3)}`)).catch(() => null)
      : Promise.resolve(null);
    const [allowed, user] = await Promise.all([
      limit.then((outcome) => {
        beside.limit = since(start);
        return outcome.success;
      }),
      checked.then((user) => {
        if (timed) record("auth", start);
        return user;
      }),
    ]);
    // The limit's refusal comes first, as when it was asked first.
    if (!allowed) return limited();
    if (!user) return json(401, { error: "unauthorized" });
    if (!allowedUser(env, user)) return json(403, { error: "user_not_allowed" });
    const openStart = performance.now();
    opened = await host.open(user, timed);
    if (timed) record("host_open", openStart);
    // The trip to the host's object and back with nothing to do there, made beside the stream's
    // join. What `host_open` takes over this is the object's own work, and any confirmation its
    // answer waits for, which since PLX-1506 a spare's claim doesn't. The object's own timers can't
    // show that, since Cloudflare's advance only after I/O.
    if (timed && !("error" in opened)) {
      const hopStart = performance.now();
      hop = host.hop().then(
        () => void (beside.host_hop = since(hopStart)),
        () => {},
      );
    }
  }
  if ("error" in opened) return json(opened.status, { error: opened.error });
  const trace = traceOf(request);
  const join = (stream: string) => {
    const object = streamObject(env, hostId, stream);
    if (!object) return json(404, { error: "not_found" });
    const said = { ...(timed ? { "x-parallax-timing": "1" } : {}), ...(trace ? { [TRACE_HEADER]: trace } : {}) };
    return object.fetch("https://stream/client", { headers: { upgrade: "websocket", ...said } });
  };
  const joinStart = performance.now();
  let response = await join(opened.stream);
  if (response.status === 409 && !("marked" in opened)) {
    // The stream already has a client: a spare whose claim the host's object lost in a reset after
    // its answer left (PLX-1506). The object stops offering it, and this client takes another, once.
    // Never a marked stream's client (0108), since another take could hand it a spare.
    const again = await host.retake(timed);
    if ("error" in again) return json(again.status, { error: again.error });
    response = await join(again.stream);
  }
  if (!timed || response.status !== 101) return response;
  record("stream_join", joinStart);
  if ("timing" in opened && opened.timing) {
    times.push(`admit;dur=${opened.timing.admitMs.toFixed(3)}`, `take;dur=${opened.timing.takeMs.toFixed(3)}`, `spare;dur=${opened.timing.spare ? 1 : 0}`);
  }
  const headers = new Headers(response.headers);
  const local = response.headers.get("server-timing");
  if (local) times.push(local);
  await hop;
  for (const name of ["limit", "jwks", "host_hop"]) if (beside[name]) times.push(`${name};${beside[name]}`);
  record("worker", start);
  headers.set("server-timing", times.join(", "));
  return new Response(null, { status: 101, webSocket: response.webSocket, headers });
}

/** The method of the route at `parts` that the hosted client calls with `fetch` (0108), if it's
 *  one of them. */
function corsMethod(parts: string[]): string | undefined {
  const [version, kind, , action] = parts;
  if (version !== "v1" || kind !== "hosts") return undefined;
  if (parts.length === 2) return "GET";
  if (parts.length === 4 && (action === "tickets" || action === "guest-tickets")) return "POST";
  return undefined;
}

/**
 * CORS for the hosted client's `fetch` routes (0108), for the origins in `HOSTED_CLIENT_ORIGINS`
 * only: a preflight from one is answered here, and every answer to one carries its origin. No other
 * origin gets either. No cookie is involved, so nothing allows credentials. CORS doesn't protect
 * these routes, since a token can be sent from a server. It only lets the client's page read them.
 */
async function cors(request: Request, env: Env, next: () => Promise<Response>): Promise<Response> {
  const method = corsMethod(new URL(request.url).pathname.split("/").slice(1));
  if (!method) return next();
  const origin = request.headers.get("origin") ?? "";
  const allowed = list(env.HOSTED_CLIENT_ORIGINS).includes(origin);
  if (request.method === "OPTIONS") {
    if (!allowed || request.headers.get("access-control-request-method") !== method)
      return json(403, { error: "origin_not_allowed" });
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": method,
        "access-control-allow-headers": "authorization",
        "access-control-max-age": "600",
        vary: "origin",
      },
    });
  }
  const response = await next();
  if (!allowed) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  // So the client's page can read when a 429 or 503 says to try again.
  headers.set("access-control-expose-headers", "retry-after");
  headers.append("vary", "origin");
  return new Response(response.body, { status: response.status, headers });
}

/**
 * The link id and the hex SHA-256 of the relay pass in a guest's `Authorization: Guest
 * <linkId>.<pass>` (0108), the pass being its 32 bytes in base64url. Null for anything else.
 */
async function guestPass(header: string | null): Promise<{ link: string; hash: string } | null> {
  const [, link = "", pass = ""] = header?.match(/^Guest ([^.\s]+)\.([A-Za-z0-9_-]{43})$/) ?? [];
  if (!LINK_ID.test(link)) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = decodeBase64url(pass);
  } catch {
    return null;
  }
  if (bytes.byteLength !== 32) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { link, hash: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") };
}

/** The signed-in routes a hosted client's token counts on (0108). Every other answers it 401. */
const HOSTED_ROUTES = new Set(["GET /hosts", "POST /hosts/:id/tickets"]);

const routes = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const parts = new URL(request.url).pathname.split("/").slice(1);
    const [version, kind, id = "", action] = parts;
    if (version !== "v1") return json(404, { error: "not_found" });
    const host = (hostId: string) => env.HOSTS.get(env.HOSTS.idFromName(hostId));

    // The routes plxd and webhook senders reach, which prove themselves to the host's object.
    const open = kind === "hooks" || (kind === "hosts" && ["host", "connect", "streams"].includes(action!));
    if (open) {
      if (!HOST_ID.test(id)) return json(404, { error: "not_found" });
      const address = network(request.headers.get("cf-connecting-ip") ?? "");
      const limit = env.ANON.limit({ key: `${address}:${id}` });
      if (kind !== "hooks") {
        const response = await relayed(env, request, id, action!, parts[4] ?? "", limit, ctx);
        const trace = action === "connect" ? traceOf(request) : undefined;
        // One past the anonymous limit gets no line.
        if (trace && (await limit).success) logEvent("client_connect", { host: short(id), trace, ...(await outcome(response)) });
        return response;
      }
      if (!(await limit).success) return limited();
      // A webhook's body is read here, after the host's object admits it, and never streamed
      // to the object, which can't answer before reading a stream without breaking.
      if (!HOOK_METHODS.has(request.method))
        return json(405, { error: "method_not_allowed" }, { allow: "GET, POST, PUT, PATCH" });
      const [hookId = "", token = ""] = parts.slice(3);
      const refused = await host(id).admitHook(hookId, token);
      if (refused)
        return json(refused.status, { error: refused.error }, { "retry-after": "60" });
      const body = await readCapped(request);
      if (body === "slow") return json(408, { error: "request_timeout" });
      if (!body) return json(413, { error: "payload_too_large" });
      const path = `/api/hooks/${hookId}/${token}${new URL(request.url).search}`;
      const request_ = { method: request.method, path, headers: forwarded(request.headers) };
      // RPC's types can't carry `unknown`, which plxd's JSON answer is.
      const answer = (await host(id).hook(hookId, request_, body)) as HookReply;
      return json(answer.status, answer.body);
    }

    if (request.method === "GET" && kind === "hosts" && !id && request.headers.has(PEER_HEADER)) {
      const user = await peerUser(env, request, "hosts");
      if (user instanceof Response) return user;
      return listHosts(env, user);
    }

    // Clerk's webhook (PLX-1612), which its signature proves. Svix sends again what the limit refuses.
    if (kind === "clerk" && id === "webhook" && parts.length === 3) {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST" });
      const address = network(request.headers.get("cf-connecting-ip") ?? "");
      if (!(await env.ANON.limit({ key: `${address}:clerk` })).success) return limited();
      return outliving(clerkWebhook(env, request), ctx);
    }

    // A guest link's holder, with no account (0108): the anonymous limit first, before any object
    // runs, then the host's object checks the pass, its link, and the budgets.
    if (request.method === "POST" && kind === "hosts" && action === "guest-tickets" && parts.length === 4) {
      if (!HOST_ID.test(id)) return json(404, { error: "not_found" });
      const address = network(request.headers.get("cf-connecting-ip") ?? "");
      if (!(await env.ANON.limit({ key: `${address}:${id}` })).success) return limited();
      const pass = await guestPass(request.headers.get("authorization"));
      if (!pass) return json(401, { error: "unauthorized" });
      const result = await host(id).guestTicket(pass.link, pass.hash);
      if ("error" in result) return json(result.status, { error: result.error });
      return json(200, result);
    }

    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
    let signedIn: Awaited<ReturnType<typeof verifyAccount>>;
    try {
      signedIn = token ? await verifyAccount(env, token) : null;
    } catch {
      return json(503, { error: "clerk_unreachable" }, { "retry-after": "60" });
    }
    const route = `${request.method} /${kind}${parts.length > 2 ? "/:id" : ""}${action ? `/${action}` : ""}`;
    // The hosted client's token counts on its two routes only (0108).
    if (!token || !signedIn || (signedIn.hosted && !HOSTED_ROUTES.has(route)))
      return json(401, { error: "unauthorized" });
    const { user, hosted } = signedIn;
    if (!allowedUser(env, user)) return json(403, { error: "user_not_allowed" });
    if (route === "GET /hosts") return listHosts(env, user, request.headers.get(WATCH_HEADER));
    const account = env.USERS.get(env.USERS.idFromName(user));
    // A ticket is a step of the hosted client's connect, so it skips the look for a tombstone: a
    // deleted account owns no host, and any it asks for is a 404.
    const isTicket = route === "POST /hosts/:id/tickets";
    const refused = isTicket ? ((await account.allow()) ? null : limited()) : await refusedBy(account);
    if (refused) return refused;

    switch (route) {
      case "POST /hosts":
        return outliving(registerHost(env, request, user, token), ctx);
      case "POST /hosts/:id/move":
        if (!HOST_ID.test(id)) return json(404, { error: "not_found" });
        return outliving(moveHost(env, request, id, user, token), ctx);
      case "DELETE /hosts/:id": {
        if (!HOST_ID.test(id)) return json(404, { error: "not_found" });
        const remove = async () =>
          (await host(id).remove(user, id)) ? json(200, { ok: true }) : json(404, { error: "not_found" });
        return outliving(remove(), ctx);
      }
      case "POST /hosts/:id/tickets": {
        if (!HOST_ID.test(id)) return json(404, { error: "not_found" });
        // The hosted client's ticket opens a stream marked as its (0108).
        const result = await host(id).ticket(user, hosted);
        if ("error" in result) return json(result.status, { error: result.error });
        return json(200, result);
      }
      case "POST /devices": {
        const body = (await request.json().catch(() => null)) as { token?: unknown; platform?: unknown } | null;
        const added =
          typeof body?.token === "string" && (await account.addDevice(body.token, body.platform === "android"));
        return added ? json(200, { ok: true }) : json(400, { error: "invalid_request" });
      }
      case "DELETE /devices/:id":
        await account.removeDevice(id);
        return json(200, { ok: true });
      default:
        return json(404, { error: "not_found" });
    }
  },
};

export default {
  // A Durable Object's reset reaches its callers as an exception, so it's logged here too. Only
  // the route's kind and a host id: a webhook's path holds its token.
  fetch(request, env, ctx?: ExecutionContext) {
    return logged(
      "worker.fetch",
      () => {
        const [, kind = "", id = ""] = new URL(request.url).pathname.split("/").slice(1);
        return { kind: scrub(kind), host: HOST_ID.test(id) ? short(id) : undefined };
      },
      () => cors(request, env, () => unlessPaused(() => routes.fetch(request, env, ctx))),
    );
  },
  // Every minute, by `[triggers]` in wrangler.toml.
  async scheduled(_, env) {
    if (turnReady(env)) await turnMeter(env).check();
  },
} satisfies ExportedHandler<Env>;
