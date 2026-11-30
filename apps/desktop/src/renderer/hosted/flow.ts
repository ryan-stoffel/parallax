// How the hosted client reaches its computer before the app loads (0108). The first computer comes
// only from a link a device the user already uses made (`#connect=<hostId>`), never from the
// relay's list, which supplies only its name, and counts only once the user confirms its code.
// Until then the page sends nothing but its sign-in, and the app's code, with anything it could
// render, isn't loaded.

import { msg } from "../../i18n";
import type { Action, Screen } from "./Boot";
import type { HostedBuild } from "./builds";
import { Refused, type Listed } from "./wire";
import type { Token } from "./oauth";
import { signIn, SignInError, type Post } from "./signIn";
import type { Kept } from "./store";

/** A computer the app may use now. */
export interface Reached {
  hostId: string;
  name: string;
  session: string;
}

/** What the flow runs on: the page, the browser's storage, Clerk, and the relay. */
export interface FlowEnv {
  build: HostedBuild;
  url: URL;
  load(): Promise<Kept>;
  save(kept: Kept): Promise<unknown>;
  /** Shows `screen`, and resolves to the choice the user made there. One without choices never does. */
  show(screen: Screen): Promise<Action>;
  /** Leaves the page for `url`, as for Clerk's sign-in. */
  navigate(url: string): void;
  /** Replaces the address bar's path and fragment without loading. */
  replaceUrl(path: string): void;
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

/** The host id a `#connect=<hostId>` link names, if any. */
export const linkedHost = (hash: string): string | undefined => /^#connect=(.*)$/.exec(hash)?.[1];

/** Shows why it stopped. Trying again loads the page anew. */
function fail(env: FlowEnv, message: string, values?: Record<string, string | number>): undefined {
  void env
    .show({ kind: "failed", message, ...(values && { values }) })
    .then(() => env.navigate("/"));
  return undefined;
}

/**
 * Runs the steps until a computer is reached, which it resolves to. Resolves to undefined when the
 * page leaves, for Clerk, or waits on the user, who tries again by reloading.
 */
export async function reach(env: FlowEnv): Promise<Reached | undefined> {
  const kept = await env.load();
  let connect: string | undefined;
  if (env.url.pathname === "/oauth/callback") {
    try {
      const { connect: named, ...token } = await env.finishSignIn(env.url);
      kept.token = token;
      await env.save(kept);
      connect = named;
    } catch (error) {
      return fail(env, (error as Error).message);
    } finally {
      env.replaceUrl("/");
    }
  } else {
    connect = linkedHost(env.url.hash);
    if (connect !== undefined) env.replaceUrl("/");
  }
  const hostId = connect ?? Object.keys(kept.hosts)[0];
  if (hostId === undefined) {
    void env.show({ kind: "link" });
    return undefined;
  }
  if (!HOST_ID.test(hostId)) return fail(env, msg("That link doesn't name a Parallax computer."));
  const confirmed = kept.hosts[hostId];
  const now = env.now();
  const token = kept.token && kept.token.expiresAt - now > MIN_LEFT_MS ? kept.token : undefined;
  if (confirmed?.session && token)
    return { hostId, name: confirmed.name, session: confirmed.session };
  // A sign-in at a computer needs a token issued within the last minute.
  if (!token || now - token.issuedAt > FRESH_MS) {
    if ((await env.show({ kind: "signIn", again: !!kept.token })) !== "signIn") return undefined;
    env.navigate(await env.authorizeUrl(hostId));
    return undefined;
  }
  void env.show({ kind: "connecting", ...(confirmed && { name: confirmed.name }) });
  try {
    const listed = (await env.listHosts(token.token)).find((host) => host.hostId === hostId);
    if (!listed) return fail(env, msg("That computer isn't on the account you signed in with."));
    const name = confirmed?.name ?? listed.name;
    if (!listed.online) return fail(env, msg("{{name}} is offline or asleep."), { name });
    void env.show({ kind: "connecting", name });
    const signed = await signIn(
      env.post(token.token, hostId),
      kept.key,
      hostId,
      token.token,
      env.label,
      !!confirmed,
    );
    let session: string;
    if ("session" in signed) session = signed.session;
    else {
      if ((await env.show({ kind: "compare", name, code: signed.code })) !== "match") {
        await signed.deny();
        return fail(
          env,
          msg("This browser didn't connect to {{name}}, since the codes didn't match."),
          { name },
        );
      }
      void env.show({ kind: "waiting", name });
      session = await signed.allowed();
    }
    kept.hosts = { ...kept.hosts, [hostId]: { name, session } };
    await env.save(kept);
    return { hostId, name, session };
  } catch (error) {
    if (error instanceof SignInError) return fail(env, error.message, error.values);
    if (error instanceof Refused)
      return fail(env, relayProblem(error.status), { status: error.status });
    return fail(env, msg("Couldn't reach that computer."));
  }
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
