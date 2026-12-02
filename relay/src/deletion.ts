import { accountOf, list } from "./clerk";
import { decodeBase64url } from "./crypto";
import { readCapped } from "./host";
import { type Env, json } from "./index";
import { logError, logEvent } from "./log";

/** How far a webhook's timestamp may be from the relay's clock, as in Svix's own libraries. Svix
 *  stamps and signs each attempt anew, so a retry hours later is as fresh as the first. */
const TOLERANCE_S = 5 * 60;
/** The most a webhook's body may hold. Clerk's `user.deleted` names the user and little else, well
 *  under a kilobyte. */
const MAX_BODY_BYTES = 64 * 1024;
/** How many signatures a webhook may carry. Svix sends one, and one more for each secret while it's
 *  rotated. */
const MAX_SIGNATURES = 8;
/** The shortest signing secret that counts, so a truncated or empty one signs nothing. Svix makes
 *  24 bytes or more. */
const MIN_SECRET_BYTES = 16;
/** A Clerk user's id. Never a `|`, so a development webhook can't name a production account by its
 *  full key (`accountOf`). */
const USER_ID = /^user_[A-Za-z0-9_-]{1,100}$/;

/** The HMAC key in a Svix signing secret, `whsec_` and base64, or null for anything else. */
async function signingKey(secret: string): Promise<CryptoKey | null> {
  if (!secret.startsWith("whsec_")) return null;
  try {
    const bytes = decodeBase64url(secret.slice("whsec_".length));
    if (bytes.byteLength < MIN_SECRET_BYTES) return null;
    return await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    return null;
  }
}

/** Whether a webhook has an id and a timestamp within [`TOLERANCE_S`] of the relay's clock. */
function fresh(headers: Headers): boolean {
  const timestamp = headers.get("svix-timestamp") ?? "";
  return (
    !!headers.get("svix-id") &&
    /^\d{1,12}$/.test(timestamp) &&
    Math.abs(Date.now() / 1000 - Number(timestamp)) <= TOLERANCE_S
  );
}

/**
 * The Clerk instance that signed this webhook, by its issuer, or null when none did. The signature
 * is Svix's: HMAC-SHA256 over `<svix-id>.<svix-timestamp>.<body>`, in base64, in a space-separated
 * list of `<version>,<signature>` of which the relay reads `v1`, among the first
 * [`MAX_SIGNATURES`]. `CLERK_WEBHOOK_SECRETS` has each instance's secret at its place in
 * `CLERK_ISSUER`, so a secret speaks only for its own instance. The body is hashed once per secret,
 * however many signatures came, since anyone can send them.
 */
async function signer(env: Env, headers: Headers, body: Uint8Array): Promise<string | null> {
  const id = headers.get("svix-id") ?? "";
  const timestamp = headers.get("svix-timestamp") ?? "";
  const signatures = (headers.get("svix-signature") ?? "").split(" ", MAX_SIGNATURES).flatMap((entry) => {
    const [version, signature] = entry.split(",");
    try {
      const bytes = version === "v1" && signature ? decodeBase64url(signature) : undefined;
      return bytes?.byteLength === 32 ? [bytes] : [];
    } catch {
      return [];
    }
  });
  if (!signatures.length) return null;
  const head = new TextEncoder().encode(`${id}.${timestamp}.`);
  const signed = new Uint8Array(head.byteLength + body.byteLength);
  signed.set(head);
  signed.set(body, head.byteLength);
  // Not `list`, which drops the blank that holds the place of an instance with no secret.
  const secrets = (env.CLERK_WEBHOOK_SECRETS ?? "").split(",").map((secret) => secret.trim());
  for (const [at, issuer] of list(env.CLERK_ISSUER).entries()) {
    const key = await signingKey(secrets[at] ?? "");
    if (!key) continue;
    const expected = await crypto.subtle.sign("HMAC", key, signed);
    if (signatures.some((signature) => crypto.subtle.timingSafeEqual(signature, expected))) return issuer;
  }
  return null;
}

/**
 * `POST /v1/clerk/webhook` (PLX-1612): Clerk says a user is deleted, and the relay deletes what it
 * keeps for that account (`UserAccount.erase`). Only a webhook signed for one of the configured
 * instances counts, and it deletes only that instance's account. A 200 says the job is done, so
 * anything else has Svix send it again. Deleting twice is harmless.
 *
 * Each endpoint's URL names its instance in `?instance=`, its issuer's host. A webhook that another
 * instance's secret matched is refused, so two secrets in the wrong order fail Clerk's test rather
 * than delete from the wrong instance. The parameter isn't signed, and can only refuse.
 */
export async function clerkWebhook(env: Env, request: Request): Promise<Response> {
  // Before the body is read or anything is hashed.
  if (!fresh(request.headers)) return json(401, { error: "unauthorized" });
  const body = await readCapped(request, MAX_BODY_BYTES);
  if (body === "slow") return json(408, { error: "request_timeout" });
  if (!body) return json(413, { error: "payload_too_large" });
  const issuer = await signer(env, request.headers, body);
  const named = new URL(request.url).searchParams.get("instance");
  if (!issuer || (named !== null && issuer !== `https://${named}`)) return json(401, { error: "unauthorized" });
  let event: { type?: unknown; data?: { id?: unknown } | null } | null;
  try {
    event = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: "invalid_request" });
  }
  // Clerk sends only the events its endpoint subscribes to. Any other needs nothing from the relay.
  if (event?.type !== "user.deleted") return json(200, { ok: true });
  const id = event.data?.id;
  if (typeof id !== "string" || !USER_ID.test(id)) return json(400, { error: "invalid_request" });
  const user = accountOf(issuer, id);
  try {
    const hosts = await env.USERS.get(env.USERS.idFromName(user)).erase(user);
    logEvent("account_deleted", { hosts });
    return json(200, { ok: true });
  } catch (error) {
    logError("worker.clerkWebhook", {}, error);
    return json(500, { error: "unfinished" });
  }
}
