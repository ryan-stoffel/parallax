// Signing in on Clerk's page, and the second step of that (0116), in which Clerk signs this phone's
// key into an ID token. With it, the account's computers let the phone in with no code. Apart from
// Account.tsx for the test.
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { t } from "i18next";

import { DEVICE_CLIENT_IDS, proofText, readIdToken, type ProofKeys } from "../../desktop/src/preload/accountProof";
import type { AccountProof } from "../../desktop/src/protocol/generated/protocol";
import { ClerkError } from "./clerkSession";
import { base64url } from "./pairing";

/** Where Clerk sends a sign-in back: one of both OAuth applications' redirect URIs. */
const REDIRECT = "parallax://oauth/callback";

/** Clerk as a sign-in uses it: its Frontend API, its page in the sign-in sheet, and its tokens. */
export interface Clerk {
  api: string;
  /** Opens a page of Clerk's, and answers the address it sent the sheet back to. */
  open: (url: string) => Promise<string>;
  /** Posts `form` to one of its OAuth endpoints. Throws `ClerkError` with its reason. */
  post: (path: "token" | "token/revoke", form: Record<string, string>) => Promise<Record<string, unknown>>;
}

/** The application for proofs on the instance at `api`, when it has one. */
export const deviceClientId = (api: string) => process.env.EXPO_PUBLIC_CLERK_DEVICE_CLIENT_ID ?? DEVICE_CLIENT_IDS[api];

/** The `nonce` that names `keys` to Clerk. */
export const proofNonce = (keys: ProofKeys) => base64url(sha256(utf8ToBytes(proofText(keys))));

/**
 * One code flow with PKCE of application `clientId`, answering the tokens it gives. `page` is where
 * the sheet starts, given Clerk's page for the flow.
 */
export async function codeFlow(
  clerk: Clerk,
  clientId: string,
  params: { scope: string; nonce?: string },
  page: (authorize: string) => string = (authorize) => authorize,
): Promise<Record<string, unknown>> {
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    state,
    code_challenge: base64url(sha256(utf8ToBytes(verifier))),
    code_challenge_method: "S256",
    ...params,
  });
  const callback = await clerk.open(page(`${clerk.api}/oauth/authorize?${query.toString()}`));
  // React Native's URL has no searchParams.
  const answer = new Map(
    (callback.split("?")[1] ?? "")
      .split("&")
      .map((pair) => pair.split("=").map((p) => decodeURIComponent(p.replaceAll("+", " "))) as [string, string]),
  );
  const code = answer.get("code");
  if (answer.get("state") !== state || !code)
    throw new Error(answer.get("error_description") ?? t("Sign-in didn't finish. Try again."));
  return clerk.post("token", {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
  });
}

/**
 * Has Clerk sign this phone's key `device` into an ID token, for the user `sub` that's signed in.
 * Clerk always adds a refresh token, and one could sign other keys in, so it's revoked before the ID
 * token is looked at, and if Clerk doesn't confirm that, nothing is kept.
 */
export async function proveKey(clerk: Clerk, device: string, sub: string | undefined): Promise<AccountProof> {
  const clientId = deviceClientId(clerk.api);
  if (!clientId) throw new Error(t("Sign-in didn't finish. Try again."));
  const nonce = proofNonce({ device });
  const { refresh_token: spare, id_token: idToken } = await codeFlow(clerk, clientId, { scope: "openid", nonce });
  if (typeof spare === "string" && !(await dropSpare(clerk, clientId, spare)))
    throw new Error(t("Clerk didn't finish the sign-in. Try again in a minute."));
  const claims = typeof idToken === "string" ? readIdToken(idToken) : {};
  if (typeof idToken !== "string" || claims.nonce !== nonce)
    throw new Error(t("Clerk's answer doesn't name this device."));
  if (!sub || claims.sub !== sub)
    throw new Error(t("That was another account. Use the one you're signed in with here."));
  return { idToken, device };
}

/** Revokes a refresh token nothing here uses, trying again from memory until Clerk answers. */
async function dropSpare(clerk: Clerk, clientId: string, token: string, wait = 5000): Promise<boolean> {
  const revoked = await clerk.post("token/revoke", { client_id: clientId, token }).then(
    () => true,
    (e: unknown) => e instanceof ClerkError && e.revoked,
  );
  if (!revoked) setTimeout(() => void dropSpare(clerk, clientId, token, Math.min(wait * 2, 3_600_000)), wait);
  return revoked;
}
