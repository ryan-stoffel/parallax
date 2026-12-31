// What the desktop and the phone share of a device's account proof (0116): an ID token in which
// Clerk names the device's keys. Pure, with nothing of Node's or the browser's.

import type { AccountProof } from "../protocol/generated/protocol";

/** The keys a device proves are on the account: its own, and its computer's relay id. */
export type ProofKeys = Pick<AccountProof, "device" | "computer">;

/**
 * The OAuth application that does nothing but sign a device's keys into an ID token, on each Clerk
 * instance that has one. On another instance, new devices ask with a code as they always did.
 */
export const DEVICE_CLIENT_IDS: Record<string, string> = {
  "https://clerk.parallax.codes": "pSYBuQAECNZfqmyp",
  "https://adjusted-mastodon-8705.clerk.accounts.dev": "KJR0Dse1v9LNmajv",
};

/**
 * What a proof's `nonce` is the SHA-256 of, in base64url. plxd and `plx connect` make the same one:
 * a change here breaks every proof out there.
 */
export const proofText = ({ device = "", computer = "" }: ProofKeys) =>
  `parallax-account-keys\ndevice:${device}\ncomputer:${computer}`;

/** The claims and the signing key's id that ID token `idToken` states, unchecked. */
export function readIdToken(idToken: string): { kid?: unknown; nonce?: unknown; sub?: unknown } {
  const [header, claims] = idToken.split(".").map((part) => {
    try {
      return JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/"))) as object;
    } catch {
      return {};
    }
  });
  const { nonce, sub } = (claims ?? {}) as { nonce?: unknown; sub?: unknown };
  return { kid: (header as { kid?: unknown }).kid, nonce, sub };
}

/**
 * Whether Clerk has replaced the key that signed `idToken`, by the keys it publishes now, `jwks`.
 * No computer can check that token anymore. An answer that lists no keys says nothing.
 */
export function signedByOldKey(idToken: string, jwks: unknown): boolean {
  const keys = (jwks as { keys?: { kid?: unknown }[] } | undefined)?.keys;
  if (!Array.isArray(keys) || !keys.length) return false;
  const { kid } = readIdToken(idToken);
  return !keys.some((key) => key.kid === kid);
}
