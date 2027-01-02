// Signing in to one computer with the account (0091, 0108): `POST /api/auth/account` with a fresh
// Clerk token, then `/api/auth/approval` for a new device's request, which both ends show the same
// commit-reveal code for. The hosted client's first computer counts only after the user confirms
// that a device they already use shows the same code, so until then nothing goes but these.

import { msg } from "../../i18n";
import {
  approvalCode,
  base64url,
  commitment,
  fromBase64url,
  proof,
  randomBytes,
  thumbprint,
} from "./crypto";
import { hostUrl, type Answer } from "./wire";

/** One `POST` to the host's `path`, with `headers` and a JSON `body`. */
export type Post = (path: string, headers: Record<string, string>, body: object) => Promise<Answer>;

/** How long a new device's request waits for Allow (`REQUEST_LIFETIME` in plxd), and a margin. */
const REQUEST_LIFETIME_MS = 10 * 60_000 + 10_000;

/** A sign-in the host is holding until a device the user already uses allows it. */
export interface Waiting {
  /** The six digits both ends show. */
  code: string;
  /**
   * Waits for Allow, after the user confirmed the code. Resolves to the session. When the connection
   * drops, calling it again waits on.
   */
  allowed(): Promise<string>;
  /** Drops the request, when the codes didn't match. */
  deny(): Promise<void>;
}

/** Why the host or this browser stopped, for people: `t(message, values)` shows it. */
export class SignInError extends Error {
  constructor(
    message: string,
    readonly values: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

/**
 * What answered failed a check that the computer the link names passes. Trying again doesn't go
 * back to it, which would give it a new sign-in.
 */
export class UnprovenError extends SignInError {}

/** The host's own reason, or `fallback`, which names `{{status}}`. */
const refusal = ({ status, json }: Answer, fallback: string) =>
  typeof json["error_description"] === "string"
    ? new SignInError(json["error_description"])
    : new SignInError(fallback, { status });

/** The bytes of a value a host sent, if it's base64url. */
function decoded(value: unknown) {
  try {
    return typeof value === "string" ? fromBase64url(value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Signs in at `hostId` with `token`, issued within the last minute, as plxd requires. A key the
 * host approved gets a session at once, which counts only at a computer this browser reached
 * before or one their `approvedHosts` name (`confirmed`): any other computer that skips the code
 * may be one a lying relay made up. Otherwise the host holds a request, and this resolves with
 * its code.
 */
export async function signIn(
  post: Post,
  key: CryptoKeyPair,
  hostId: string,
  token: string,
  label: string,
  confirmed: boolean,
): Promise<{ session: string } | Waiting> {
  const account = "/api/auth/account";
  const started = await post(
    account,
    { DPoP: await proof(key, "POST", hostUrl(hostId, account), token) },
    { token, clientLabel: label },
  );
  const sessionOf = (answer: Answer) => {
    if (!confirmed)
      throw new UnprovenError(
        msg("That computer showed no code to compare, so this browser didn't connect to it."),
      );
    const session = answer.json["accessToken"];
    if (typeof session !== "string" || !session)
      throw new SignInError(msg("That computer sent no session."));
    return { session };
  };
  if (started.status === 200) return sessionOf(started);
  if (started.status !== 202)
    throw refusal(started, msg("That computer refused this browser ({{status}})."));
  const request = String(started.json["request"]);
  const committed = String(started.json["commitment"]);
  const approval = async (body: object) => {
    const path = "/api/auth/approval";
    return post(
      path,
      { DPoP: await proof(key, "POST", hostUrl(hostId, path)) },
      { request, ...body },
    );
  };
  const value = randomBytes(32);
  const step = await approval({ value: base64url(value) });
  if (step.status === 200) return sessionOf(step);
  if (step.status !== 202) throw refusal(step, msg("That request wasn't allowed ({{status}})."));
  // Only now does the host show its value, which must be the one it committed to.
  const hostValue = decoded(step.json["value"]);
  if (!hostValue || (await commitment(hostValue)) !== committed)
    throw new UnprovenError(msg("Another computer answered for that one."));
  const code = await approvalCode(hostValue, value, hostId, await thumbprint(key));
  return {
    code,
    async allowed() {
      const giveUp = Date.now() + REQUEST_LIFETIME_MS;
      while (Date.now() < giveUp) {
        const answer = await approval({ wait: true });
        if (answer.status === 200) {
          const session = answer.json["accessToken"];
          if (typeof session === "string" && session) return session;
          throw new SignInError(msg("That computer sent no session."));
        }
        if (answer.status !== 202)
          throw refusal(answer, msg("That request wasn't allowed ({{status}})."));
      }
      throw new SignInError(msg("That request wasn't allowed in time."));
    },
    async deny() {
      await approval({ deny: true }).catch(() => undefined);
    },
  };
}
