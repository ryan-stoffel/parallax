import { DurableObject } from "cloudflare:workers";

import type { Env } from "./index";
import { logError, logEvent } from "./log";
import { revokeTurn, turnCredential, type TurnCredential, turnUsage } from "./turn";

const GB = 1e9;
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

/**
 * What one credential may use before the relay has counted it and stopped it: 100 Mbit/s each way,
 * past which Cloudflare drops a TURN client's packets, for 240 s. That is 30 s until its bytes are
 * in Cloudflare's analytics, 180 s until the third reading in a row fails, and 30 s to end it. Each
 * credential that works holds this much of the month back.
 */
export const UNCOUNTED = 6 * GB;

/** How many credentials that work an account may have, for all its hosts together. */
export const MAX_LIVE = 6;

/** How many credentials to end at once. A Worker's seventh open request waits for one of the others,
 *  and its time to answer runs meanwhile. */
const REVOKES = 6;

/** Cloudflare's figures as last read, `at` when: the bytes of each UTC day in [`DAYS`], and the
 *  accounts past their limit on the day of `at`. */
type Reading = { at: number; days: Record<string, number>; over: string[] };

/** A credential that works until `ends`, for the session on host `host`'s stream `stream`. */
type Live = { username: string; account: string; host: string; stream: string; ends: number };

/** The UTC day of a time, as `2026-12-31`. */
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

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
 * Worker's schedule has this read Cloudflare's figures every minute, and without a recent reading it
 * gives out none.
 */
export class TurnMeter extends DurableObject<Env> {
  /** The accounts whose credential Cloudflare is making now, so that a burst counts too. */
  private asking: string[] = [];

  /**
   * A credential for the session on `stream` of `account`'s host `host`, whose other open streams are
   * `others`. Or why there is none: `unavailable` without a recent reading, `daily_limit` once the
   * account used its day, `monthly_limit` when the month has no room for one more, and `rate_limited`
   * when the account has [`MAX_LIVE`].
   */
  async issue(account: string, host: string, stream: string, others: string[]): Promise<TurnCredential | { error: string }> {
    // A session asks again only once it left its last route, and a closed one is on none.
    const unused = this.live().filter((held) => held.host === host && !others.includes(held.stream));
    this.ctx.waitUntil(this.revoke(unused));
    const error = this.refusal(account, unused);
    if (error) return { error };
    this.asking.push(account);
    try {
      const credential = await turnCredential(this.env, account);
      if (!credential) return { error: "failed" };
      const ends = Date.now() + credential.ttl * 1000;
      this.save([...this.live(), { username: credential.username, account, host, stream, ends }]);
      return credential;
    } finally {
      this.asking.splice(this.asking.indexOf(account), 1);
    }
  }

  private refusal(account: string, unused: Live[]): string | null {
    const reading = this.recent();
    if (!reading) return "unavailable";
    if (this.over(reading).includes(account)) return "daily_limit";
    const freed = new Set(unused.map(({ username }) => username));
    const held = this.live().filter(({ username }) => !freed.has(username));
    const holders = [...held.map((credential) => credential.account), ...this.asking];
    if (holders.length >= this.room(reading)) return "monthly_limit";
    return holders.filter((holder) => holder === account).length >= MAX_LIVE ? "rate_limited" : null;
  }

  /**
   * Reads Cloudflare's figures, then ends the credentials there's no longer room for: those of an
   * account past its day, then the soonest to end, and every one without a recent reading. Logs one
   * `turn_usage` line, which is how the relay's owner sees a limit reached (README.md).
   */
  async check() {
    await this.read();
    const reading = this.recent();
    const room = reading ? this.room(reading) : 0;
    const over = reading ? this.over(reading) : [];
    const live = this.live();
    const past = live.filter(({ account }) => over.includes(account));
    const within = live.filter(({ account }) => !over.includes(account));
    const revoked = await this.revoke([...past, ...within.slice(0, Math.max(0, within.length - room))]);
    const left = this.live();
    // Without those that ended by themselves.
    this.save(left);
    logEvent("turn_usage", {
      route: room ? "open" : "closed",
      ...(!room && { why: reading ? "monthly_limit" : "unread" }),
      month_gb: reading && this.used(reading) / GB,
      month_limit_gb: this.monthly() / GB,
      day_limit_gb: this.daily() / GB,
      accounts_past_day: over.length,
      credentials: left.length,
      credentials_room: room,
      revoked,
    });
  }

  /** Saves Cloudflare's figures. When they can't be read, the last ones stay and grow old. */
  private async read() {
    const at = Date.now();
    const saved = this.ctx.storage.kv.get<Reading>("reading");
    const oldest = day(at - (DAYS - 1) * DAY);
    // From the day before the last reading, since a day's last bytes come after it ends.
    const since = saved && saved.at <= at ? day(saved.at - DAY) : oldest;
    try {
      const usage = await turnUsage(this.env, since > oldest ? since : oldest, day(at));
      const days: Reading["days"] = {};
      // A day's figure never goes down, so one that Cloudflare lost makes no room.
      for (const [date, bytes] of [...Object.entries(saved?.days ?? {}), ...usage.days])
        if (date >= oldest) days[date] = Math.max(days[date] ?? 0, bytes);
      const before = saved && day(saved.at) === day(at) ? saved.over : [];
      const past = [...usage.accounts].filter(([, bytes]) => bytes >= this.daily()).map(([account]) => account);
      this.ctx.storage.kv.put("reading", { at, days, over: [...new Set([...before, ...past])] } satisfies Reading);
    } catch (error) {
      logError("turn_usage", {}, error);
    }
  }

  /** Ends `credentials` before their time, and answers how many. One that Cloudflare couldn't end
   *  still counts, and the next check tries again if there's still no room for it. */
  private async revoke(credentials: Live[]): Promise<number> {
    if (!credentials.length) return 0;
    const ended = new Set<string>();
    const end = async ({ username }: Live) => void ((await revokeTurn(this.env, username)) && ended.add(username));
    for (let at = 0; at < credentials.length; at += REVOKES)
      await Promise.all(credentials.slice(at, at + REVOKES).map(end));
    this.save(this.live().filter(({ username }) => !ended.has(username)));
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

  /** How many credentials may work at once, so that all of them together stay inside the month. */
  private room(reading: Reading) {
    return this.daily() ? Math.max(0, Math.floor((this.monthly() - this.used(reading)) / UNCOUNTED)) : 0;
  }

  /** The credentials that still work, the soonest to end first. */
  private live(): Live[] {
    return (this.ctx.storage.kv.get<Live[]>("live") ?? []).filter(({ ends }) => ends > Date.now());
  }

  private save(live: Live[]) {
    this.ctx.storage.kv.put("live", live);
  }
}
