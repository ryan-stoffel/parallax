// The hosted client's sign-in (0108): an OAuth authorization code flow with PKCE (S256) by hand,
// over `fetch`, as the desktop's account.ts runs it, with no script from Clerk. Scopes are
// `profile email` only: no `offline_access`, so the page never holds a refresh token, only an
// access token that lasts a day.

import { msg } from "../../i18n";
import type { HostedBuild } from "./builds";
import { base64url, pkceChallenge, randomBytes } from "./crypto";

export const SCOPES = "profile email";

/** Where Clerk sends a sign-in back to, the one redirect the build's OAuth application allows. */
export const redirectUri = (build: HostedBuild) => `${build.origin}/oauth/callback`;

/** What the page keeps across the trip to Clerk, in this tab only. */
const PENDING = "parallax.signIn";

interface Pending {
  state: string;
  verifier: string;
  /** The host id the link named, kept so the page goes on to it after signing in. */
  connect?: string;
}

/** An access token, and when it was issued and expires, by this browser's clock. */
export interface Token {
  token: string;
  issuedAt: number;
  expiresAt: number;
}

/** Why a sign-in didn't finish, and the host the link named, if this tab started the sign-in. */
export class UnfinishedSignIn extends Error {
  constructor(
    message: string,
    readonly connect?: string,
  ) {
    super(message);
  }
}

/** Clerk's page to sign in at, for a new verifier and `state`, which `storage` keeps meanwhile. */
export async function authorizeUrl(
  build: HostedBuild,
  connect: string | undefined,
  storage: Storage = sessionStorage,
): Promise<string> {
  const pending: Pending = {
    state: base64url(randomBytes(16)),
    verifier: base64url(randomBytes(32)),
    ...(connect && { connect }),
  };
  storage.setItem(PENDING, JSON.stringify(pending));
  const url = new URL(`${build.clerk}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: build.clientId,
    redirect_uri: redirectUri(build),
    scope: SCOPES,
    state: pending.state,
    code_challenge: await pkceChallenge(pending.verifier),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/**
 * Finishes a sign-in Clerk sent back to `callback`: checks its `state` against the one this tab
 * kept, which it forgets either way, then trades the code for a token. Resolves to the token and
 * the host the link named, or rejects with `UnfinishedSignIn`, its message for people, marked for `t`.
 */
export async function finishSignIn(
  build: HostedBuild,
  callback: URL,
  storage: Storage = sessionStorage,
  now = Date.now,
): Promise<Token & { connect?: string }> {
  const raw = storage.getItem(PENDING);
  storage.removeItem(PENDING);
  const pending = raw ? (JSON.parse(raw) as Pending) : undefined;
  const params = callback.searchParams;
  if (!pending || params.get("state") !== pending.state)
    throw new UnfinishedSignIn(msg("That sign-in didn't start here. Sign in again."));
  const code = params.get("code");
  if (!code)
    throw new UnfinishedSignIn(
      params.get("error_description") ?? msg("The sign-in was cancelled."),
      pending.connect,
    );
  const answer = await fetch(`${build.clerk}/oauth/token`, {
    method: "POST",
    credentials: "omit",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(build),
      client_id: build.clientId,
      code_verifier: pending.verifier,
    }),
  }).catch(() => undefined);
  const body = (await answer?.json().catch(() => undefined)) as
    | { access_token?: string; expires_in?: number; error_description?: string }
    | undefined;
  if (!answer?.ok || !body?.access_token)
    throw new UnfinishedSignIn(
      body?.error_description ?? msg("Parallax couldn't finish signing in."),
      pending.connect,
    );
  const issuedAt = now();
  return {
    token: body.access_token,
    issuedAt,
    expiresAt: issuedAt + (body.expires_in ?? 86_400) * 1000,
    ...(pending.connect && { connect: pending.connect }),
  };
}
