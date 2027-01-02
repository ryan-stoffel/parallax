// Parallax Connect can be paused: the relay then answers each request with an error, until it comes
// back by itself (PLX-2017, 0091). Computers on the same network, over SSH, and this one keep working.

/**
 * The longest wait before Parallax Connect is asked again while it's paused. Each wait is a random
 * half to all of it, so each app is back within 10 minutes and they don't come back in step: a pause
 * can last days, and every computer and app waits for the same moment.
 */
export const PAUSED_MS = 10 * 60_000;

/**
 * Whether `body`, which came with a refusal, says that Parallax Connect is paused: the relay's own
 * `{"error":"paused"}`, or Cloudflare's error 1103 when the relay can't run, as text, JSON or a page.
 * Cloudflare doesn't say which HTTP status that has, so a caller reads the body of any refusal.
 */
export const saysPaused = (body: string): boolean =>
  /"error"\s*:\s*"paused"/.test(body) ||
  body
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()
    .includes("errorcode1103");

/** How long to leave it alone once it said so, in ms. */
export const pausedWait = () => (PAUSED_MS * (1 + Math.random())) / 2;

/** The pause as this app last heard of it. While it's on, only the user's own action asks the relay. */
export class ConnectPause {
  /** When it ends, by `Date.now()`, since `performance.now()` can stop during a sleep. */
  private until = 0;

  /** `onHeard` runs each time an answer says that Parallax Connect is paused. */
  constructor(private readonly onHeard?: () => void) {}

  get on(): boolean {
    const left = this.until - Date.now();
    // More than a whole wait is left only when the clock was set back.
    return left > 0 && left <= PAUSED_MS;
  }

  /** An answer said so, so the next try waits. */
  heard(): void {
    this.until = Date.now() + pausedWait();
    this.onHeard?.();
  }

  /** The relay answered, the user asked to try again, or the computer woke or got its network back. */
  end(): void {
    this.until = 0;
  }
}
