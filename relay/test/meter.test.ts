// What stops the UDP relay before it costs anything (0118, PLX-2008).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../src/index";
import { DAILY_GB, MAX_LIVE, MONTHLY_GB, STALE, turnMeter, UNCOUNTED } from "../src/meter";
import { MAX_ROWS, TURN_TTL } from "../src/turn";
import { testEnv } from "./helpers";
import { cloudflare, metering, TURN_SECRETS } from "./turn-cloudflare";

const GB = 1e9;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let world: ReturnType<typeof cloudflare>;
/** The relay's clock, which a test sets. */
let now: number;
const at = (time: string) => (now = Date.parse(time));

beforeEach(() => {
  world = cloudflare();
  at("2027-01-05T12:00:30Z");
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fresh = (vars?: Record<string, string>) =>
  metering(testEnv.TURN_METER.get(testEnv.TURN_METER.idFromName(crypto.randomUUID())), vars);
const given = { username: expect.any(String), credential: expect.any(String), ttl: TURN_TTL };

it("gives credentials under the limits, from Cloudflare's figures alone", async () => {
  const meter = fresh();
  world.used = [
    { hour: "2026-12-06T00:00:00Z", account: "a", into: 400 * GB, out: 100 * GB },
    { hour: "2027-01-05T11:00:00Z", account: "a", into: 0.3 * GB, out: 0.1 * GB },
  ];
  await meter.check();
  expect(await meter.issue("a")).toEqual(given);
  const [{ url, init }] = world.requests as [{ url: string; init: RequestInit }];
  expect(url).toBe("https://api.cloudflare.com/client/v4/graphql");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer usage-token");
  expect(world.queries[0]).toContain('accountTag: "cloudflare-account"');
  // The first reading takes all 31 days, and a later one only the last two.
  expect(world.queries[0]).toContain('date_geq: "2026-12-06", date_leq: "2027-01-05"');
  now += MINUTE;
  await meter.check();
  expect(world.queries[1]).toContain('days: callsTurnUsageAdaptiveGroups(limit: 10000, filter: { date_geq: "2027-01-04"');
  expect(world.revoked).toEqual([]);
});

describe("the monthly limit", () => {
  it("counts both ways over 31 days, whatever month they're in, and opens again by itself", async () => {
    const meter = fresh();
    world.used = [
      { hour: "2026-12-10T09:00:00Z", into: 300 * GB, out: 200 * GB },
      { hour: "2027-01-04T09:00:00Z", into: 100 * GB, out: 300 * GB },
    ];
    // December 10 is still one of the 31 days on January 9, and no longer on the 10th.
    for (const time of ["2027-01-05T12:00:00Z", "2027-01-09T23:59:00Z"]) {
      at(time);
      await meter.check();
      expect(await meter.issue("a"), time).toEqual({ error: "monthly_limit" });
    }
    at("2027-01-10T00:00:00Z");
    await meter.check();
    expect(await meter.issue("a")).toEqual(given);
  });

  it("ends every credential once it's reached", async () => {
    const meter = fresh();
    await meter.check();
    for (let n = 1; n <= 8; n++) await meter.issue(`account ${n}`);
    world.used = [{ hour: "2027-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
    now += MINUTE;
    await meter.check();
    expect(world.revoked).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `user-${n}`));
    expect(await meter.live()).toEqual([]);
    // No more at once than a Worker may have waiting.
    expect(world.revoking.most).toBe(6);
  });

  it("doesn't open when Cloudflare's count falls", async () => {
    const meter = fresh();
    for (const into of [MONTHLY_GB * GB, 1 * GB]) {
      world.used = [{ hour: "2027-01-05T11:00:00Z", into }];
      now += MINUTE;
      await meter.check();
      expect(await meter.issue("a")).toEqual({ error: "monthly_limit" });
    }
  });

  it("holds back what each credential could use uncounted, also from ones asked for together", async () => {
    const meter = fresh();
    world.used = [{ hour: "2027-01-05T11:00:00Z", into: MONTHLY_GB * GB - 3 * UNCOUNTED }];
    await meter.check();
    const answers = await Promise.all(["a", "b", "c", "d", "e"].map((account) => meter.issue(account, account, [])));
    expect(answers.filter((answer) => "username" in answer)).toHaveLength(3);
    expect(answers.filter((answer) => "error" in answer && answer.error === "monthly_limit")).toHaveLength(2);
    // The next reading leaves room for one of them.
    world.used.push({ hour: "2027-01-05T12:00:00Z", into: 1.5 * UNCOUNTED });
    now += MINUTE;
    await meter.check();
    expect(world.revoked).toHaveLength(2);
    expect(await meter.live()).toHaveLength(1);
  });
});

describe("an account's daily limit", () => {
  it("ends only that account's credentials, until the next UTC day", async () => {
    const meter = fresh();
    at("2027-01-31T23:57:00Z");
    await meter.check();
    await meter.issue("a");
    await meter.issue("b");
    world.used = [
      { hour: "2027-01-31T23:00:00Z", account: "a", into: (DAILY_GB / 2) * GB, out: (DAILY_GB / 2) * GB },
      { hour: "2027-01-31T23:00:00Z", account: "b", into: (DAILY_GB / 2) * GB },
    ];
    now += MINUTE;
    await meter.check();
    expect(world.revoked).toEqual(["user-1"]);
    expect(await meter.issue("a")).toEqual({ error: "daily_limit" });
    expect(await meter.issue("b")).toEqual(given);
    // A figure that falls the same day doesn't open it.
    world.used = [];
    now += MINUTE;
    await meter.check();
    expect(await meter.issue("a")).toEqual({ error: "daily_limit" });
    at("2027-02-01T00:00:00Z");
    expect(await meter.issue("a")).toEqual(given);
    await meter.check();
    expect(await meter.issue("a")).toEqual(given);
  });

  it("lets an account hold only so many credentials, less those of sessions that are over", async () => {
    const meter = fresh();
    await meter.check();
    const streams = Array.from({ length: MAX_LIVE }, (_, n) => `stream ${n}`);
    for (const stream of streams) expect(await meter.issue("a", stream)).toEqual(given);
    expect(await meter.issue("a", "one more", streams)).toEqual({ error: "rate_limited" });
    expect(await meter.issue("b")).toEqual(given);
    // Stream 0 closed, and stream 1 asks again, so it left the route its last one was for.
    expect(await meter.issue("a", "stream 1", streams.slice(2))).toEqual(given);
    await expect.poll(() => world.revoked).toEqual(["user-1", "user-2"]);
    expect(await meter.issue("a", "one more", streams.slice(1))).toEqual(given);
    // Each works for an hour, whatever became of its session.
    now += TURN_TTL * 1000;
    await meter.check();
    expect(await meter.live()).toEqual([]);
  });
});

describe("without a count", () => {
  const row = (sum: object, hour: unknown = "2027-01-05T11:00:00Z") => ({ dimensions: { datetimeHour: hour }, sum });
  const answer = (days: unknown) => ({ data: { viewer: { accounts: [{ days, today: [] }] } } });
  const good = { egressBytes: 1, ingressBytes: 1 };

  it.each([
    ["an error", { data: null, errors: [{ message: "not authorized for that account" }] }],
    ["no account", { data: { viewer: { accounts: [] } }, errors: null }],
    ["no rows", answer(undefined)],
    ["a full page", answer(Array(MAX_ROWS).fill(row(good)))],
    ["no figure", answer([row({ egressBytes: 1 })])],
    ["a figure below zero", answer([row({ egressBytes: 1, ingressBytes: -1 })])],
    ["no day", answer([row(good, "yesterday")])],
  ])("gives out nothing when Cloudflare answers with %s", async (_, body) => {
    const meter = fresh();
    expect(await meter.issue("a")).toEqual({ error: "unavailable" });
    world.usage = body;
    await meter.check();
    expect(await meter.issue("a")).toEqual({ error: "unavailable" });
    world.usage = undefined;
    await meter.check();
    expect(await meter.issue("a")).toEqual(given);
  });

  it("carries on through two failed readings, then ends every credential, until one works", async () => {
    const meter = fresh();
    world.used = [{ hour: "2027-01-05T11:00:00Z", into: MONTHLY_GB * GB - UNCOUNTED }];
    await meter.check();
    await meter.issue("a");
    world.status.usage = 500;
    for (const minute of [1, 2]) {
      now += MINUTE;
      await meter.check();
      expect(world.revoked, `minute ${minute}`).toEqual([]);
    }
    now += MINUTE;
    await meter.check();
    expect(world.revoked).toEqual(["user-1"]);
    expect(await meter.issue("a")).toEqual({ error: "unavailable" });
    // What passed while it couldn't be read counts once it can.
    now += 3 * DAY;
    world.status.usage = 200;
    world.used.push({ hour: "2027-01-06T11:00:00Z", into: UNCOUNTED });
    await meter.check();
    expect(await meter.issue("a")).toEqual({ error: "monthly_limit" });
  });

  it("doesn't trust a reading that is too old, or from a clock that was ahead", async () => {
    const meter = fresh();
    await meter.check();
    const read = now;
    for (const [time, answer] of [
      [read + STALE, given],
      [read + STALE + 1, { error: "unavailable" }],
      [read - DAY, { error: "unavailable" }],
    ] as const) {
      now = time;
      expect(await meter.issue("a", "stream", [])).toEqual(answer);
    }
    // The next reading then takes all 31 days again.
    await meter.check();
    expect(world.queries.at(-1)).toContain('date_geq: "2026-12-05", date_leq: "2027-01-04"');
  });
});

it("tries again to end a credential that Cloudflare couldn't", async () => {
  const meter = fresh();
  await meter.check();
  await meter.issue("a", "stream");
  world.used = [{ hour: "2027-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
  world.status.revoke = 500;
  await meter.check();
  expect(await meter.live()).toEqual(["stream"]);
  world.status.revoke = 204;
  await meter.check();
  expect(world.revoked).toEqual(["user-1"]);
});

it("takes its limits from the Worker's vars, and a limit it can't read is no route", async () => {
  world.used = [{ hour: "2027-01-05T11:00:00Z", account: "a", into: 2 * GB }];
  const more = fresh({ TURN_DAILY_GB: "3" });
  await more.check();
  expect(await more.issue("a")).toEqual(given);
  const less = fresh({ TURN_MONTHLY_GB: "2" });
  await less.check();
  expect(await less.issue("b")).toEqual({ error: "monthly_limit" });
  for (const [name, value] of [["TURN_MONTHLY_GB", "9OO"], ["TURN_MONTHLY_GB", "Infinity"], ["TURN_DAILY_GB", ""]] as const) {
    const none = fresh({ [name]: value });
    await none.check();
    expect(await none.issue("b"), `${name}=${value}`).toEqual({ error: "monthly_limit" });
  }
});

it("says every minute what was used and whether the route is open, with no id or secret", async () => {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line) => void lines.push(String(line)));
  const meter = fresh();
  const account = "0123456789abcdef".repeat(4);
  await meter.check();
  await meter.issue(account);
  world.used = [{ hour: "2027-01-05T12:00:00Z", account, into: MONTHLY_GB * GB }];
  now += MINUTE;
  await meter.check();
  world.usage = { errors: [{ message: `no access to ${account}` }] };
  now += STALE + 1;
  await meter.check();
  const said = lines.map((line) => JSON.parse(line)).filter(({ event }) => event === "turn_usage");
  expect(said).toMatchObject([
    { route: "open", month_gb: 0, month_limit_gb: MONTHLY_GB, credentials: 0 },
    { route: "closed", why: "monthly_limit", month_gb: MONTHLY_GB, accounts_past_day: 1, credentials: 0, revoked: 1 },
    { route: "closed", why: "unread" },
  ]);
  expect(lines.join("\n")).toContain("Cloudflare refused: no access to [cut]");
  for (const secret of [account, "user-1", "secret-1", "usage-token", "cloudflare-account"])
    expect(lines.join("\n")).not.toContain(secret);
});

it("reads on the Worker's schedule, only with every one of its secrets", async () => {
  await metering(turnMeter(testEnv)).check();
  world.queries = [];
  const run = (secrets: object) => worker.scheduled({} as ScheduledController, { ...testEnv, ...secrets });
  for (const name of Object.keys(TURN_SECRETS)) await run({ ...TURN_SECRETS, [name]: undefined });
  expect(world.queries).toEqual([]);
  await run(TURN_SECRETS);
  expect(world.queries).toHaveLength(1);
});
