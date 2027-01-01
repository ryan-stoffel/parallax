// One try at connecting to another of the user's computers (PLX-1996, 0091). Each has a random id,
// which the app makes, that's in this app's logs, in `plxd`'s on both computers, and in Parallax
// Connect's own, so one try's lines can be matched. It says nothing of the user or the computers,
// and nothing is decided by it.
//
// `plxd dial` reads the id from its environment, since an older one would refuse a flag it doesn't
// know, and when it fails prints where the try stopped (`daemon/src/attempt.rs`):
//
//   plxd dial: attempt 0123456789abcdef stopped at stream: offline

/** The parts of the way to another computer, in order. The names are plxd's (`Stage`). */
export const CONNECT_STAGES = [
  /** The account's sign-in, as Parallax Connect takes it. */
  "signIn",
  /** This computer's connection to Parallax Connect. */
  "relay",
  /** The other computer's own connection to Parallax Connect. */
  "stream",
  /** plxd answering on the other computer, over any route. */
  "listener",
  /** The other computer proving its key. */
  "key",
  /** The other computer letting this one in. */
  "access",
  /** The session it opened. */
  "session",
] as const;
export type ConnectStage = (typeof CONNECT_STAGES)[number];

/** Why a try stopped. The names are plxd's (`Reason`), but for `incompatible`, which only the app sees. */
export const CONNECT_REASONS = [
  /** The app gave no sign-in: it's signed out, or has no fresh one yet. */
  "noToken",
  /** Parallax Connect didn't take the sign-in. */
  "refused",
  "rateLimited",
  "dailyLimit",
  /** Parallax Connect is paused (`connectPause.ts`). */
  "paused",
  /** The other computer has as many connections open as it may. */
  "busy",
  /** Nothing took the connection. At `signIn`, Parallax Connect couldn't reach Clerk to check it. */
  "unreachable",
  /** It took too long. */
  "timeout",
  /** The other computer isn't connected to Parallax Connect. */
  "offline",
  /** The other computer was told, and didn't join. */
  "noAnswer",
  /** The account has no such computer. */
  "notFound",
  /** Another key answered. */
  "wrongKey",
  /** The other computer hasn't let this one in yet. */
  "notApproved",
  /** The other computer's plxd speaks another version of the protocol. */
  "incompatible",
  /** Anything else, whose text is in the error's `stderr`. */
  "failed",
] as const;
export type ConnectReason = (typeof CONNECT_REASONS)[number];

/** Where a try stopped, and why. */
export type ConnectStop = { stage: ConnectStage; reason: ConnectReason };

/** A new try's id: 64 random bits, as 16 hex characters. */
export function newAttemptId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What tells `plxd dial` the id of its try, and the name to log the computer by. */
export const attemptEnv = (id: string, name: string): Record<string, string> => ({
  PLXD_CONNECT_TRACE: id,
  // Starting a program with a NUL in its environment throws, and the other computer picks its name.
  PLXD_CONNECT_NAME: name.replace(/\p{Cc}/gu, " ").slice(0, 100),
});

const STOPPED = /^plxd dial: attempt ([0-9a-f]{16}) stopped at (\w+): (\w+)\r?\n?/gm;

/**
 * Where `plxd dial` said the try `id` stopped. The last such line counts, as the error above it can
 * quote another computer. A reason from a newer plxd is `failed`, and a stage from one is nothing.
 */
export function stopIn(stderr: string, id: string): ConnectStop | undefined {
  const said = [...stderr.matchAll(STOPPED)].findLast((line) => line[1] === id);
  const stage = CONNECT_STAGES.find((each) => each === said?.[2]);
  const reason = CONNECT_REASONS.find((each) => each === said?.[3]);
  return stage && { stage, reason: reason ?? "failed" };
}

/** `stderr` without those lines, for the tooltip. */
export const withoutStop = (stderr: string) => stderr.replace(STOPPED, "");
