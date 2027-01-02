// How the hosted client reaches its computer before the app loads (0108). The first computer comes
// only from a link a device the user already uses made (`#connect=<hostId>`), never from the
// relay's list, which supplies only its name, and counts only once the user confirms its code.
// Until then the page sends nothing but its sign-in, and the app's code, with anything it could
// render, isn't loaded. Further computers come from the `approvedHosts` of computers reached
// before, by pinned host id. Opening one loads the page anew, so its code shows here too, before
// the app's code and any document preview it renders (PLX-1655).

import { msg } from "../../i18n";
import type { HostedComputer } from "../../preload/bridge";
import type { AccessState } from "../../protocol/generated/protocol";
import type { Action, Screen } from "./Boot";
import type { HostedBuild } from "./builds";
import { newDpopKey } from "./crypto";
import { Paused } from "./paused";
import { Refused, type Listed } from "./wire";
import { UnfinishedSignIn, type Token } from "./oauth";
import { withKey, withoutRequest, withRequest } from "./requests";
import {
  KeyRemoved,
  NoCodeError,
  RequestOver,
  signIn,
  SignInError,
  UnprovenError,
  type Post,
  type Waiting,
} from "./signIn";
import type { Confirmed, Kept } from "./store";

/** A computer the app may use now. */
export interface Reached {
  hostId: string;
  name: string;
  session: string;
}

/**
 * What Try again goes on with. The link's part left the address bar as the page read it, so only
 * this page's memory has it, until the user tries again or the page goes.
 */
export interface Again {
  /** The computer the try was for. */
  connect: string;
  /** Signs in first, since Parallax Connect refused that try's account or sign-in. */
  signIn?: boolean;
  /** The request that waits for Allow, its code confirmed, which needs no new sign-in. */
  waiting?: Waiting & { name: string };
}

/** What the flow runs on: the page, the browser's storage, Clerk, and the relay. */
export interface FlowEnv {
  build: HostedBuild;
  url: URL;
  load(): Promise<Kept>;
  /** Changes what's kept as it is now, since another tab may have changed it, and answers with it. */
  change(edit: (kept: Kept) => void): Promise<Kept>;
  /** Shows `screen`, and resolves to the choice the user made there. One without choices never does. */
  show(screen: Screen): Promise<Action>;
  /** Leaves the page for `url`, as for Clerk's sign-in. */
  navigate(url: string): void;
  /** Replaces the address bar's path and fragment without loading. */
  replaceUrl(path: string): void;
  /** Runs the steps again in this page, as `reach` with `again`. */
  retry(again: Again): void;
  authorizeUrl(connect: string | undefined): Promise<string>;
  finishSignIn(callback: URL): Promise<Token & { connect?: string }>;
  listHosts(token: string): Promise<Listed[]>;
  post(token: string, hostId: string): Post;
  /** This browser's name in the computer's list of devices. */
  label: string;
  now(): number;
}

/** plxd takes an account sign-in only with a token this fresh (`FRESH_SECONDS`), less a margin. */
const FRESH_MS = 45_000;
/** A token with less than this left gets no new streams: the browser signs in again first. */
const MIN_LEFT_MS = 60_000;

const HOST_ID = /^[A-Za-z0-9_-]{43}$/;

const NO_MATCH = msg("This browser didn't connect to {{name}}, since the codes didn't match.");

/**
 * Whether the browser reached `hostId` before, or a computer it reached names it in
 * `approvedHosts`. That carries through chains: a computer reached by another's list counts as
 * reached, and its own list counts too (0108's note of 2026-11-30).
 */
export const trusted = (kept: Kept, hostId: string) =>
  Object.hasOwn(kept.hosts, hostId) ||
  Object.entries(kept.hosts).some(
    ([id, host]) => id !== hostId && host.approvedHosts?.includes(hostId),
  );

/** This browser's key at the computer `hostId`, which its session there is bound to. */
export const keyAt = (kept: Kept, hostId: string) => kept.hosts[hostId]?.key ?? kept.key;

/**
 * Puts `state`'s `approvedHosts`, never its `allowedHosts`, beside reached computer `hostId` in
 * `kept`. Answers whether it did: only a computer this browser reached vouches for others.
 */
export function withApprovedHosts(
  kept: Kept,
  hostId: string,
  state: Pick<AccessState, "approvedHosts">,
): boolean {
  const reached = kept.hosts[hostId];
  if (!reached || !Array.isArray(state.approvedHosts)) return false;
  const approvedHosts = state.approvedHosts.filter((id) => HOST_ID.test(id) && id !== hostId);
  kept.hosts[hostId] = { ...reached, approvedHosts };
  return true;
}

/**
 * The computers the hosted client offers (0108): those it reached and those their `approvedHosts`
 * name, never `allowedHosts`, by pinned host id. The relay's list says only which are online and
 * their names, and one it lists alone isn't offered. One it doesn't list can't be reached either.
 */
export function computersOf(
  kept: Kept,
  current: string,
  listed: Listed[],
  now: number,
): HostedComputer[] {
  const ids = new Set(Object.keys(kept.hosts));
  for (const host of Object.values(kept.hosts))
    for (const id of host.approvedHosts ?? []) if (HOST_ID.test(id)) ids.add(id);
  return listed
    .filter((host) => ids.has(host.hostId))
    .map(({ hostId, name, online }) => ({
      hostId,
      name: name || kept.hosts[hostId]?.name || "",
      online,
      current: hostId === current,
      signIn: hostId !== current && needsSignIn(kept, hostId, now),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether opening `hostId` goes through Clerk's sign-in first: it does unless this browser has a
 * session there and a token that still works, or a token fresh enough for plxd to take anywhere.
 */
function needsSignIn(kept: Kept, hostId: string, now: number): boolean {
  const token = kept.token;
  const usable = !!token && token.expiresAt - now > MIN_LEFT_MS;
  const fresh = usable && now - token.issuedAt <= FRESH_MS;
  return !((usable && !!kept.hosts[hostId]?.session) || fresh);
}

/** What opening another computer runs on. */
export interface OpenEnv {
  load(): Promise<Kept>;
  /** Loads the page anew at `path`, as `/#connect=<hostId>`. */
  reload(path: string): void;
  /** Leaves the page for `url`, as for Clerk's sign-in. */
  navigate(url: string): void;
  authorizeUrl(connect: string): Promise<string>;
  now(): number;
}

/**
 * Opens `hostId` in place of the computer the app shows, if the hosted client offers it. The page
 * always loads anew, so a code to confirm shows before the app does. One with no session here
 * signs in through Clerk first, unless the token is fresh enough for plxd, since each computer
 * takes only a sign-in made within the last minute.
 */
export async function openComputer(env: OpenEnv, hostId: string): Promise<void> {
  const kept = await env.load();
  if (!HOST_ID.test(hostId) || !trusted(kept, hostId)) return;
  if (needsSignIn(kept, hostId, env.now())) env.navigate(await env.authorizeUrl(hostId));
  else env.reload(`/#connect=${hostId}`);
}

/** The host id a `#connect=<hostId>` link names, if any. */
export const linkedHost = (hash: string): string | undefined => /^#connect=(.*)$/.exec(hash)?.[1];

/**
 * Shows why it stopped. Trying again goes on with `again`. Without it, no computer is known, or the
 * one that answered isn't to be trusted, so the page loads anew without the link.
 */
function fail(
  env: FlowEnv,
  again: Again | undefined,
  message: string,
  values?: Record<string, string | number>,
): undefined {
  void env
    .show({ kind: "failed", message, ...(values && { values }) })
    .then(() => (again ? env.retry(again) : env.navigate("/")));
  return undefined;
}

/**
 * Runs the steps until a computer is reached, which it resolves to: the one `again` names, or else
 * the page's link. Resolves to undefined when the page leaves, for Clerk, or waits on the user,
 * whose Try again runs them with a new `again`.
 */
export async function reach(env: FlowEnv, again?: Again): Promise<Reached | undefined> {
  let kept = await env.load();
  let connect: string | undefined;
  if (again) connect = again.connect;
  else if (env.url.pathname === "/oauth/callback") {
    try {
      const { connect: named, ...token } = await env.finishSignIn(env.url);
      kept = await env.change((now) => (now.token = token));
      connect = named;
    } catch (error) {
      const named = error instanceof UnfinishedSignIn ? error.connect : undefined;
      return fail(env, named ? { connect: named } : undefined, (error as Error).message);
    } finally {
      env.replaceUrl("/");
    }
  } else {
    connect = linkedHost(env.url.hash);
    if (connect !== undefined) env.replaceUrl("/");
  }
  const hostId = connect ?? kept.last ?? Object.keys(kept.hosts)[0];
  if (hostId === undefined) {
    void env.show({ kind: "link" });
    return undefined;
  }
  if (!HOST_ID.test(hostId))
    return fail(env, undefined, msg("That link doesn't name a Parallax computer."));
  const confirmed = kept.hosts[hostId];
  const now = env.now();
  const usable = !again?.signIn && !!kept.token && kept.token.expiresAt - now > MIN_LEFT_MS;
  const token = usable ? kept.token : undefined;
  if (confirmed?.session && token) {
    if (kept.last !== hostId) await env.change((now) => (now.last = hostId));
    return { hostId, name: confirmed.name, session: confirmed.session };
  }
  if (again?.waiting) return allow(env, hostId, again.waiting);
  // A sign-in at a computer needs a token issued within the last minute.
  if (!token || now - token.issuedAt > FRESH_MS) {
    // The token still works at the computers that gave it a session, but not for a new one.
    const further =
      !!token && Object.entries(kept.hosts).some(([id, host]) => id !== hostId && host.session);
    const ended = !!kept.token && !again?.signIn;
    const screen: Screen = { kind: "signIn", again: ended, ...(further && { further }) };
    if ((await env.show(screen)) !== "signIn") return undefined;
    env.navigate(await env.authorizeUrl(hostId));
    return undefined;
  }
  void env.show({ kind: "connecting", ...(confirmed && { name: confirmed.name }) });
  try {
    const listed = (await env.listHosts(token.token)).find((host) => host.hostId === hostId);
    if (!listed)
      return fail(
        env,
        { connect: hostId, signIn: true },
        msg("That computer isn't on the account you signed in with."),
      );
    const name = confirmed?.name ?? listed.name;
    if (!listed.online)
      return fail(env, { connect: hostId }, msg("{{name}} is offline or asleep."), { name });
    void env.show({ kind: "connecting", name });
    const { signed, key } = await ask(env, kept, token.token, hostId);
    if ("session" in signed) return await keep(env, { hostId, name, ...signed }, key);
    if ((await env.show({ kind: "compare", name, code: signed.code })) !== "match") {
      await env.change((now) => forget(now, hostId)).catch(() => undefined);
      await signed.deny();
      return fail(env, undefined, NO_MATCH, { name });
    }
    // The user vouched for this computer now, so it may answer with a session at once from here on.
    // That's how a page that's gone by the time of the Allow gets in on its next load.
    await env.change((now) => confirm(now, hostId, { name, ...(key && { key }) }));
    return await allow(env, hostId, { ...signed, name });
  } catch (error) {
    return stopped(env, error, { connect: hostId });
  }
}

/** Adds `found` to what `kept` has of the computer `hostId`, which makes it one this browser uses. */
function confirm(kept: Kept, hostId: string, found: Confirmed): void {
  kept.hosts = { ...kept.hosts, [hostId]: { ...kept.hosts[hostId], ...found } };
}

/** Forgets the computer `hostId`, whose codes didn't match, but for how often it was asked. */
function forget(kept: Kept, hostId: string): void {
  const { [hostId]: _gone, ...others } = kept.hosts;
  kept.hosts = others;
  if (kept.last === hostId) delete kept.last;
  kept.asked = withKey(kept.asked, hostId);
}

/**
 * Signs in at the computer `hostId` with this browser's key there, and answers with the key too when
 * it isn't the browser's own. A computer nothing vouches for may know that key already, when the user
 * allowed it after the page that showed the code was gone. It then asks once more with a new key,
 * which only that computer gets, so there is a code to compare.
 */
async function ask(env: FlowEnv, kept: Kept, token: string, hostId: string) {
  const at = async (key: CryptoKeyPair | undefined) => {
    const valueFor = async (id: string, commitment: string) => {
      const { asked } = await env.change((now) => {
        now.asked = withRequest(now.asked, hostId, { id, commitment }, env.now(), key);
      });
      return asked![hostId]!.request!.value;
    };
    const signed = await signIn(
      env.post(token, hostId),
      key ?? kept.key,
      hostId,
      token,
      env.label,
      trusted(kept, hostId),
      valueFor,
    );
    return { signed, key };
  };
  try {
    return await at((kept.hosts[hostId] ?? kept.asked?.[hostId])?.key);
  } catch (error) {
    if (!(error instanceof NoCodeError)) throw error;
    // That answer ended the key's request, and the new one gets a value of its own. It's kept
    // before the computer knows it, which then takes no other key while its request waits.
    const key = await newDpopKey();
    await env.change((now) => (now.asked = withKey(now.asked, hostId, key)));
    return at(key);
  }
}

/** Waits for Allow on the request whose code the user confirmed. */
async function allow(
  env: FlowEnv,
  hostId: string,
  waiting: NonNullable<Again["waiting"]>,
): Promise<Reached | undefined> {
  const { name } = waiting;
  void env.show({ kind: "waiting", name });
  try {
    return await keep(env, { hostId, name, session: await waiting.allowed() });
  } catch (error) {
    return stopped(env, error, { connect: hostId, waiting });
  }
}

/** Keeps the session `reached`'s computer gave, for the next page too, and the `key` it's bound to. */
async function keep(env: FlowEnv, reached: Reached, key?: CryptoKeyPair): Promise<Reached> {
  const { hostId, name, session } = reached;
  await env.change((kept) => {
    // The codes didn't match in another tab meanwhile, so the computer stays forgotten.
    if (!trusted(kept, hostId)) throw new UnprovenError(NO_MATCH, { name });
    confirm(kept, hostId, { name, session, ...(key && { key }) });
    kept.last = hostId;
    kept.asked = withKey(kept.asked, hostId);
  });
  return reached;
}

/** Shows what stopped the try. Try again goes on with `again`, as far as the error leaves it. */
async function stopped(env: FlowEnv, error: unknown, again: Again): Promise<undefined> {
  const { connect } = again;
  if (error instanceof SignInError) {
    const proven = !(error instanceof UnprovenError);
    // The next request is for the same key, unless it can't be.
    const drop = error instanceof RequestOver ? withoutRequest : withKey;
    if (!proven || error instanceof RequestOver || error instanceof KeyRemoved)
      await env.change((kept) => (kept.asked = drop(kept.asked, connect))).catch(() => undefined);
    return fail(env, proven ? { connect } : undefined, error.message, error.values);
  }
  // By the time it's back, this needs a new sign-in, which only the user can start.
  if (error instanceof Paused)
    return fail(
      env,
      again,
      msg(
        "Parallax Connect is paused. Try again later. Your computers keep working, and the Parallax app still reaches them on the same network.",
      ),
    );
  if (error instanceof Refused) {
    const { status } = error;
    const next = status === 401 ? { connect, signIn: true } : again;
    return fail(env, next, relayProblem(status), { status });
  }
  return fail(env, again, msg("Couldn't reach that computer."));
}

/** Why the relay refused, for people, by its status, as `t(problem, { status })` shows it. */
export function relayProblem(status: number): string {
  if (status === 503) return msg("That computer is offline or asleep.");
  if (status === 429)
    return msg("Too many connections to that computer this minute. Try again shortly.");
  if (status === 401 || status === 403)
    return msg("Parallax Connect didn't take this browser's sign-in.");
  if (status === 404) return msg("Parallax Connect doesn't know that computer.");
  return msg("Parallax Connect refused the connection ({{status}}).");
}
