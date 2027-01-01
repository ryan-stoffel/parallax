import { DurableObject } from "cloudflare:workers";

import type { Env } from "./index";
import { logError, logEvent } from "./log";
import { revokeTurn, timeLimit, turnCredential, type TurnCredential, turnReady, turnUsage } from "./turn";

const GB = 1e9;
const MINUTE = 60_000;
const DAY = 24 * 60 * 60 * 1000;

/** The limits when the Worker's vars don't set them, in GB: all accounts together in [`DAYS`], and
 *  one account in a UTC day. */
export const MONTHLY_GB = 900;
export const DAILY_GB = 0.5;

/** The days in a row that the monthly limit covers, today included. Cloudflare's billing month
 *  starts on the account's own day, not on the 1st, and any such month fits in these. */
const DAYS = 31;

/** How old the last good reading may be. One is due every minute, so two may fail. */
export const STALE = 150_000;

/** How long packets may still pass once a credential ended or was revoked, which Cloudflare doesn't
 *  document. Measured, it took up to 115 s after an end and 286 s after a revoke (0118). A credential
 *  counts for this long after its own end, also one that was revoked. */
export const TAIL = 6 * MINUTE;

/**
 * What each credential holds back of the month: all that a session can pass on it at 100 Mbit/s each
 * way, about where Cloudflare starts to drop its packets. So even if nothing is ever revoked, this is
 * enough:
 * - For both ways in 840 s. plxd leaves the route a minute before the credential's end, which stays
 *   the same when it's handed on. The use has to be counted before the place is free, [`TAIL`] after
 *   that end. With a reading as old as [`STALE`], it may show in Cloudflare's analytics 270 s late,
 *   and the longest measured was 180 (0118).
 * - For the one way that Cloudflare charges for in 1,680 s, longer than a credential's whole life
 *   (`TURN_TTL`) and [`TAIL`], if a session doesn't leave.
 */
export const UNCOUNTED = 21 * GB;

/** How many credentials that work an account may have, for all its hosts together. */
export const MAX_LIVE = 6;

/** How many that still count, working or not, which is an account's fair share. Enough for [`MAX_LIVE`]
 *  sessions that stay on the route, since the credential that one had before still counts for a while. */
export const MAX_HELD = 2 * MAX_LIVE;

/** How much longer a credential must work for the next session to get it, once its own is over. plxd
 *  leaves the route a minute before the end, and a route of under 5 minutes makes it wait for the next. */
export const REUSE = 8 * MINUTE;

/** How much of the places a day has to take at once for the relay's owner to get an email. */
const NEARLY_FULL = 3 / 4;

/** How often a day's email is tried, since one that arrived can still answer with an error, and how
 *  long each try may take. Cloudflare documents no limit of its own. */
const EMAIL_TRIES = 3;
const EMAIL_LIMIT = 30_000;

/** A day's first refusals are saved one by one, up to this many. Then only each one that many further
 *  is, so that a route that is always full costs nothing noticeable. The next check saves the rest. */
const SAVED_REFUSALS = 100;

/** How many credentials to revoke at once. A Worker's seventh open request waits for one of the others,
 *  and its time to answer runs meanwhile. */
const REVOKES = 6;

/** Cloudflare's figures as last read, `at` when: the bytes of each UTC day in [`DAYS`], and the
 *  accounts past their limit on the day of `at`. */
type Reading = { at: number; days: Record<string, number>; over: string[] };

/** A credential that Cloudflare takes until `ends`, for the session on host `host`'s stream
 *  `stream`. Revoking it moves `ends` to that time. It holds its part of the month `until` [`TAIL`]
 *  after its own end, which nothing moves, since a revoke that Cloudflare confirms may stop nothing.
 *  It has its `password` only while the computer's next session may get it, which is [`reusable`]. */
type Held = {
  username: string;
  password?: string;
  account: string;
  host: string;
  stream: string;
  ends: number;
  until: number;
};

/** What one UTC day saw (PLX-2052): the `most` places taken at once, and how many requests for a
 *  credential were `refused` for lack of a place. Nothing in it says whose. */
type Count = { most: number; refused: number };

/** The last UTC day with an email to send, and how many tries it has `left`: 0 once one was sent. */
type Notice = { day: string; left: number };

const reusable = (held: Held): held is Held & { password: string } =>
  held.password !== undefined && held.ends - Date.now() >= REUSE;

/** The UTC day of a time, as `2026-12-31`. */
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The first of the [`DAYS`] that end with the one of a time. */
const firstDay = (at: number) => day(at - (DAYS - 1) * DAY);

/** A limit in bytes, `standard` GB when its var is unset. One that isn't a number above 0 is 0, which
 *  turns the route off. */
function limit(gb: string | undefined, standard: number): number {
  const set = Number(gb ?? standard);
  return Number.isFinite(set) && set > 0 ? set * GB : 0;
}

/** The Worker's one meter. In eastern North America, since an object stays near where it was first
 *  asked for, and the schedule can run anywhere. */
export const turnMeter = (env: Env) =>
  env.TURN_METER.get(env.TURN_METER.idFromName("all"), { locationHint: "enam" });

/**
 * Counts what the UDP relay uses, and alone gives out its credentials, so that it stays inside what
 * Cloudflare gives free (0118, PLX-2008). Cloudflare has no limit of its own for its TURN server. The
 * Worker's schedule has this read Cloudflare's figures every minute. Without a recent reading it
 * gives out none and revokes the rest, by its own alarm when the schedule doesn't run.
 */
export class TurnMeter extends DurableObject<Env> {
  /** The accounts whose credential Cloudflare is making now, so that a burst counts too. */
  private asking: string[] = [];

  /** Each UTC day of the last [`DAYS`], as counted so far. */
  private counts = this.ctx.storage.kv.get<Record<string, Count>>("counts") ?? {};

  /** Whether an email is on its way, so that no two are. */
  private mailing = false;

  /**
   * A credential for the session on `stream` of `account`'s host `host`, whose other open streams are
   * `others`. Or why there is none: `unavailable` without the secrets or a recent reading,
   * `daily_limit` once the account used its day, `monthly_limit` when the month has no room for one
   * more, and `rate_limited` when the account has [`MAX_LIVE`] or [`MAX_HELD`]. Answers within the
   * 6 s that plxd waits.
   *
   * A session on a computer whose last one is over gets that one's credential while it can, so that
   * connections that drop often don't use up the account's share (PLX-2036).
   */
  async issue(account: string, host: string, stream: string, others: string[]): Promise<TurnCredential | { error: string }> {
    // A session asks again only once it left its last route, and a closed one is on none.
    const free = this.working().filter((held) => held.host === host && !others.includes(held.stream));
    const again = free.filter(reusable).filter((held) => held.account === account);
    const over = this.revoke(free.filter((held) => !again.some(({ username }) => username === held.username)));
    const next = this.closed(account) ? undefined : again.at(-1);
    if (next) {
      // Nothing is awaited since `free`, so no other session gets it too.
      this.save(this.held().map((held) => (held.username === next.username ? { ...held, stream } : held)));
      this.ctx.waitUntil(over);
      const ttl = Math.floor((next.ends - Date.now()) / 1000);
      return { username: next.username, credential: next.password, ttl };
    }
    await over;
    const error = this.refusal(account);
    if (error === "monthly_limit") this.count(1);
    if (error) return { error };
    this.asking.push(account);
    try {
      const credential = await turnCredential(this.env, account);
      if (!credential) return { error: "failed" };
      const { username, credential: password, ttl } = credential;
      const ends = Date.now() + ttl * 1000;
      this.save([...this.held(), { username, password, account, host, stream, ends, until: ends + TAIL }]);
      await this.watch();
      return credential;
    } finally {
      this.asking.splice(this.asking.indexOf(account), 1);
    }
  }

  /** Why the account gets no credential at all, not even one that already counts. A host's object can
   *  run the last deploy's version for a while and still ask, so this checks the secrets too. */
  private closed(account: string): string | null {
    const reading = turnReady(this.env) ? this.recent() : undefined;
    if (!reading) return "unavailable";
    return this.over(reading).includes(account) ? "daily_limit" : null;
  }

  /** Why it gets no new one. */
  private refusal(account: string): string | null {
    const closed = this.closed(account);
    if (closed) return closed;
    if (this.held().length + this.asking.length >= this.room(this.recent()!)) return "monthly_limit";
    const asking = this.asking.filter((other) => other === account).length;
    const own = (credentials: Held[]) => credentials.filter((held) => held.account === account).length + asking;
    return own(this.working()) >= MAX_LIVE || own(this.held()) >= MAX_HELD ? "rate_limited" : null;
  }

  /** Has [`check`] run without the Worker's schedule: when the last reading gets too old, or in a
   *  minute if it is. Only while a credential works, so a meter at rest sets none. */
  private watch() {
    const reading = this.recent();
    return this.ctx.storage.setAlarm(reading ? reading.at + STALE + 1 : Date.now() + MINUTE);
  }

  /** Only when Cloudflare skipped the schedule for [`STALE`], or the usage token is gone. */
  alarm() {
    return this.check();
  }

  /**
   * Reads Cloudflare's figures, then revokes the credentials there's no longer room for: those of an
   * account past its day, then the soonest to end, and every one without a recent reading. Logs a
   * `turn_usage` line and a table of the last [`DAYS`], which is how the relay's owner sees a limit
   * reached and how full the route gets (README.md).
   */
  async check() {
    await this.read();
    const reading = this.recent();
    const room = reading ? this.room(reading) : 0;
    const over = reading ? this.over(reading) : [];
    const working = this.working();
    const past = working.filter(({ account }) => over.includes(account));
    const within = working.filter(({ account }) => !over.includes(account));
    const revoked = await this.revoke([...past, ...within.slice(0, Math.max(0, within.length - room))]);
    const left = this.working();
    // Without those that no longer count.
    this.save(this.held());
    if (left.length) await this.watch();
    this.count();
    logEvent("turn_usage", {
      route: room ? "open" : "closed",
      ...(!room && { why: reading ? "monthly_limit" : "unread" }),
      month_gb: reading && this.used(reading) / GB,
      month_limit_gb: this.monthly() / GB,
      day_limit_gb: this.daily() / GB,
      accounts_past_day: over.length,
      credentials: left.length,
      places_used: this.held().length,
      places: room,
      revoked,
    });
    // Not JSON as the other lines are, since a person reads it, in `wrangler tail`.
    console.log(`turn_usage by day\n${this.table()}`);
    // Not awaited: only one alarm runs at a time, and an email that hangs would hold up the next.
    if (reading) this.ctx.waitUntil(this.notice(room, this.used(reading)));
  }

  /** Counts the places taken now, and `more` requests that were refused for lack of one. */
  private count(more = 0) {
    const at = Date.now();
    const last = this.counts[day(at)];
    const refused = (last?.refused ?? 0) + more;
    this.counts[day(at)] = { most: Math.max(last?.most ?? 0, this.held().length), refused };
    if (more && refused > SAVED_REFUSALS && refused % SAVED_REFUSALS) return;
    this.counts = Object.fromEntries(Object.entries(this.counts).filter(([date]) => date >= firstDay(at)));
    this.ctx.storage.kv.put("counts", this.counts);
  }

  /** The last [`DAYS`] as text, the newest first. A day on which nothing ran has no line. */
  private table(): string {
    const bytes = this.ctx.storage.kv.get<Reading>("reading")?.days ?? {};
    const days = Object.entries(this.counts).sort().reverse();
    return [
      ["UTC day   ", "most places", "refused", "GB"],
      ...days.map(([date, { most, refused }]) => [date, `${most}`, `${refused}`, ((bytes[date] ?? 0) / GB).toFixed(2)]),
    ]
      .map((row) => row.map((cell) => cell.padStart(11)).join("  "))
      .join("\n");
  }

  /** Emails the relay's owner, once on a day whose most places reach [`NEARLY_FULL`] of the `room`
   *  there is. */
  private async notice(room: number, used: number) {
    const today = day(Date.now());
    const most = this.counts[today]?.most;
    if (!this.env.TURN_NOTICES || this.mailing || !most || most < room * NEARLY_FULL) return;
    const last = this.ctx.storage.kv.get<Notice>("notice");
    const left = last?.day === today ? last.left : EMAIL_TRIES;
    if (!left) return;
    // Before the try, so that a restart gives the day no more of them.
    this.ctx.storage.kv.put("notice", { day: today, left: left - 1 } satisfies Notice);
    this.mailing = true;
    using limit = timeLimit(EMAIL_LIMIT);
    try {
      const late = new Promise<never>((_, reject) =>
        limit.signal.addEventListener("abort", () => reject(limit.signal.reason)),
      );
      const sent = this.env.TURN_NOTICES.send({
        from: "relay@parallax.codes",
        to: "support@parallax.codes",
        subject: `Parallax Relay${this.env.REQUIRE_ALLOWED_USERS ? " (staging)" : ""}: the fast route had ${most} places taken, of ${room}`,
        text: [
          `Today ${most} of the fast route's places were taken at once. It has ${room} now. The last ${DAYS} days used ${(used / GB).toFixed(0)} GB of ${this.monthly() / GB}.`,
          "Sessions that find no place stay on the relay as before, with no error.",
          this.table(),
          "What the numbers mean: https://github.com/ryan-stoffel/parallax/blob/develop/relay/README.md#limits",
          "This comes at most once a day.",
        ].join("\n\n"),
      });
      await Promise.race([sent, late]);
      this.ctx.storage.kv.put("notice", { day: today, left: 0 } satisfies Notice);
    } catch (error) {
      logError("turn_notice", {}, error);
    } finally {
      this.mailing = false;
    }
  }

  /** Saves Cloudflare's figures. When they can't be read, the last ones stay and grow old. */
  private async read() {
    if (!turnReady(this.env)) return;
    const at = Date.now();
    const saved = this.ctx.storage.kv.get<Reading>("reading");
    const oldest = firstDay(at);
    // Every day on the first reading of each, for figures that came late. Then the last two.
    const since = saved && day(saved.at) === day(at) ? day(at - DAY) : oldest;
    try {
      const usage = await turnUsage(this.env, since, at);
      // Not `saved`, since a reading that started later may have ended first.
      const last = this.ctx.storage.kv.get<Reading>("reading");
      const days: Reading["days"] = {};
      // A day's figure never goes down, so one that Cloudflare lost makes no room.
      for (const [date, bytes] of [...Object.entries(last?.days ?? {}), ...usage.days])
        if (date >= oldest) days[date] = Math.max(days[date] ?? 0, bytes);
      const before = last && day(last.at) === day(at) ? last.over : [];
      const past = [...usage.accounts].filter(([, bytes]) => bytes >= this.daily()).map(([account]) => account);
      this.ctx.storage.kv.put("reading", { at, days, over: [...new Set([...before, ...past])] } satisfies Reading);
    } catch (error) {
      logError("turn_usage", {}, error);
    }
  }

  /** Revokes `credentials`, and answers how many it could. One that it couldn't still works, and the
   *  next check tries again if there's still no room for it. */
  private async revoke(credentials: Held[]): Promise<number> {
    if (!credentials.length) return 0;
    // Before anything is awaited, so that no session gets one that is about to stop.
    const stopping = new Set(credentials.map(({ username }) => username));
    this.save(this.held().map((held) => (stopping.has(held.username) ? { ...held, password: undefined } : held)));
    const ended = new Set<string>();
    const end = async ({ username }: Held) => void ((await revokeTurn(this.env, username)) && ended.add(username));
    for (let at = 0; at < credentials.length; at += REVOKES)
      await Promise.all(credentials.slice(at, at + REVOKES).map(end));
    const now = Date.now();
    this.save(this.held().map((held) => (ended.has(held.username) ? { ...held, ends: Math.min(held.ends, now) } : held)));
    return ended.size;
  }

  /** The last reading, unless it's older than [`STALE`]. One from the future is a wrong clock's. */
  private recent(): Reading | undefined {
    const reading = this.ctx.storage.kv.get<Reading>("reading");
    return reading && Math.abs(Date.now() - reading.at) <= STALE ? reading : undefined;
  }

  /** The accounts that used their day, which ends at 00:00 UTC. */
  private over({ at, over }: Reading): string[] {
    return day(at) === day(Date.now()) ? over : [];
  }

  private monthly() {
    return limit(this.env.TURN_MONTHLY_GB, MONTHLY_GB);
  }

  private daily() {
    return limit(this.env.TURN_DAILY_GB, DAILY_GB);
  }

  private used({ days }: Reading) {
    return Object.values(days).reduce((sum, bytes) => sum + bytes, 0);
  }

  /** How many places there are, one for each credential that still counts, so that all of them
   *  together stay inside the month. */
  private room(reading: Reading) {
    return this.daily() ? Math.max(0, Math.floor((this.monthly() - this.used(reading)) / UNCOUNTED)) : 0;
  }

  /** The credentials that still count, the first given first. */
  private held(): Held[] {
    return (this.ctx.storage.kv.get<Held[]>("held") ?? []).filter(({ until }) => until > Date.now());
  }

  /** Those of them that Cloudflare still takes. */
  private working(): Held[] {
    return this.held().filter(({ ends }) => ends > Date.now());
  }

  /** Without the passwords that no session may get any more. [`check`] saves too, so one is gone about
   *  a minute after that. */
  private save(held: Held[]) {
    this.ctx.storage.kv.put("held", held.map((one) => (reusable(one) ? one : { ...one, password: undefined })));
  }
}
