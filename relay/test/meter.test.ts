// What stops the UDP relay at its limits (0118, PLX-2008).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../src/index";
import { DAILY_GB, MAX_HELD, MAX_LIVE, MONTHLY_GB, REUSE, STALE, TAIL, turnMeter, UNCOUNTED } from "../src/meter";
import { MAX_ROWS, TURN_TTL, turnCredential } from "../src/turn";
import { testEnv } from "./helpers";
import { cloudflare, metering, TURN_SECRETS } from "./turn-cloudflare";

const GB = 1e9;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let world: ReturnType<typeof cloudflare>;
/** The relay's clock, which a test sets. Far ahead, so that no alarm comes due by itself. */
let now: number;
const at = (time: string) => (now = Date.parse(time));

beforeEach(() => {
  world = cloudflare();
  at("2099-01-05T12:00:30Z");
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fresh = (vars?: Record<string, unknown>) =>
  metering(testEnv.TURN_METER.get(testEnv.TURN_METER.idFromName(crypto.randomUUID())), vars);
const given = { username: expect.any(String), credential: expect.any(String), ttl: TURN_TTL };

it("gives credentials under the limits, from Cloudflare's figures alone", async () => {
  const meter = fresh();
  world.used = [
    { hour: "2098-12-06T00:00:00Z", account: "a", into: 400 * GB, out: 100 * GB },
    { hour: "2099-01-05T11:00:00Z", account: "a", into: 0.3 * GB, out: 0.1 * GB },
  ];
  await meter.check();
  expect(await meter.issue("a")).toEqual(given);
  const [{ url, init }] = world.requests as [{ url: string; init: RequestInit }];
  expect(url).toBe("https://api.cloudflare.com/client/v4/graphql");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer usage-token");
  expect(world.queries[0]).toContain('accountTag: "cloudflare-account"');
  // A day's first reading takes all 31 days, and a later one only the last two.
  expect(world.queries[0]).toContain('datetime_geq: "2098-12-06T00:00:00Z", datetime_leq: "2099-01-05T12:00:30.000Z"');
  now += MINUTE;
  await meter.check();
  expect(world.queries[1]).toContain('days: callsTurnUsageAdaptiveGroups(limit: 10000, filter: { datetime_geq: "2099-01-04T00:00:00Z"');
  at("2099-01-06T00:00:30Z");
  await meter.check();
  expect(world.queries[2]).toContain('datetime_geq: "2098-12-07T00:00:00Z", datetime_leq: "2099-01-06T00:00:30.000Z"');
  expect(world.revoked).toEqual([]);
});

it("sees new use in each reading, though Cloudflare repeats its answer to a question it had before", async () => {
  const meter = fresh();
  // A day's first two readings ask for different days, and its later ones for the same.
  for (let minute = 0; minute < 2; minute++, now += MINUTE) await meter.check();
  world.used = [{ hour: "2099-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
  await meter.check();
  expect(await meter.issue("a")).toEqual({ error: "monthly_limit" });
});

describe("the monthly limit", () => {
  it("counts both ways over 31 days, whatever month they're in, and opens again by itself", async () => {
    const meter = fresh();
    world.used = [
      { hour: "2098-12-10T09:00:00Z", into: 300 * GB, out: 200 * GB },
      { hour: "2099-01-04T09:00:00Z", into: 100 * GB, out: 300 * GB },
    ];
    // December 10 is still one of the 31 days on January 9, and no longer on the 10th.
    for (const time of ["2099-01-05T12:00:00Z", "2099-01-09T23:59:00Z"]) {
      at(time);
      await meter.check();
      expect(await meter.issue("a"), time).toEqual({ error: "monthly_limit" });
    }
    at("2099-01-10T00:00:00Z");
    await meter.check();
    expect(await meter.issue("a")).toEqual(given);
  });

  it("ends every credential once it's reached", async () => {
    const meter = fresh();
    await meter.check();
    for (let n = 1; n <= 8; n++) await meter.issue(`account ${n}`);
    world.used = [{ hour: "2099-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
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
      world.used = [{ hour: "2099-01-05T11:00:00Z", into }];
      now += MINUTE;
      await meter.check();
      expect(await meter.issue("a")).toEqual({ error: "monthly_limit" });
    }
  });

  it("doesn't open when an older reading ends after a newer one", async () => {
    const meter = fresh();
    await meter.check();
    let answer!: () => void;
    world.slow = new Promise((resolve) => (answer = resolve));
    const older = meter.check();
    await expect.poll(() => world.queries).toHaveLength(2);
    now += 1;
    world.used = [{ hour: "2099-01-05T12:00:00Z", account: "a", into: MONTHLY_GB * GB }];
    await meter.check();
    answer();
    await older;
    expect(await meter.issue("a")).toEqual({ error: "daily_limit" });
    expect(await meter.issue("b")).toEqual({ error: "monthly_limit" });
  });

  it("holds back all that a session at 100 Mbit/s each way can pass on a credential", () => {
    const oneWay = 100e6 / 8;
    // Both ways, until plxd leaves the route, a minute before the credential's end.
    expect(UNCOUNTED).toBeGreaterThanOrEqual(2 * oneWay * (TURN_TTL - 60));
    // Its place is free only once that is counted, which took up to 180 s (0118), by a reading nearly too old.
    expect(60_000 + TAIL - STALE).toBeGreaterThanOrEqual(180_000);
    // The way Cloudflare charges for, when nothing can be revoked: its life, and its last packets.
    expect(UNCOUNTED).toBeGreaterThanOrEqual(oneWay * (TURN_TTL + TAIL / 1000));
  });

  it("holds back what each credential could use uncounted, also from ones asked for together", async () => {
    const meter = fresh();
    world.used = [{ hour: "2099-01-05T11:00:00Z", into: MONTHLY_GB * GB - 3 * UNCOUNTED }];
    await meter.check();
    const answers = await Promise.all(["a", "b", "c", "d", "e"].map((account) => meter.issue(account, account, [])));
    expect(answers.filter((answer) => "username" in answer)).toHaveLength(3);
    expect(answers.filter((answer) => "error" in answer && answer.error === "monthly_limit")).toHaveLength(2);
    // The next reading leaves room for one of them.
    world.used.push({ hour: "2099-01-05T12:00:00Z", into: 1.5 * UNCOUNTED });
    now += MINUTE;
    await meter.check();
    expect(world.revoked).toHaveLength(2);
    expect(await meter.live()).toHaveLength(1);
  });
});

/** Until the meter hands on none of the credentials it has given so far. */
async function tooLate(meter: ReturnType<typeof fresh>) {
  now += TURN_TTL * 1000 - REUSE + 1;
  await meter.check();
}

describe("an account's daily limit", () => {
  it("ends only that account's credentials, until the next UTC day", async () => {
    const meter = fresh();
    at("2099-01-31T23:57:00Z");
    await meter.check();
    await meter.issue("a");
    await meter.issue("b");
    world.used = [
      { hour: "2099-01-31T23:00:00Z", account: "a", into: (DAILY_GB / 2) * GB, out: (DAILY_GB / 2) * GB },
      { hour: "2099-01-31T23:00:00Z", account: "b", into: (DAILY_GB / 2) * GB },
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
    at("2099-02-01T00:00:00Z");
    expect(await meter.issue("a")).toEqual(given);
    await meter.check();
    expect(await meter.issue("a")).toEqual(given);
  });

  it("lets an account hold only so many credentials, less those of sessions that are over", async () => {
    const meter = fresh();
    await meter.check();
    const streams = Array.from({ length: MAX_LIVE }, (_, n) => `stream ${n}`);
    // Two more ask at the same time.
    const answers = await Promise.all([...streams, "x", "y"].map((stream) => meter.issue("a", stream, streams)));
    expect(answers).toEqual([...streams.map(() => given), { error: "rate_limited" }, { error: "rate_limited" }]);
    expect(await meter.issue("a", "one more", streams)).toEqual({ error: "rate_limited" });
    expect(await meter.issue("b")).toEqual(given);
    // Stream 0 closed, and stream 1 asks again, so it left the route its last one was for.
    await tooLate(meter);
    expect(await meter.issue("a", "stream 1", streams.slice(2))).toEqual(given);
    await expect.poll(() => world.revoked).toEqual(["user-1", "user-2"]);
    expect(await meter.issue("a", "one more", streams.slice(1))).toEqual(given);
    // Each works until its own end, whatever became of its session.
    now += TURN_TTL * 1000;
    await meter.check();
    expect(await meter.live()).toEqual([]);
  });

  it("gives an account only its share of those that count, also once they're revoked", async () => {
    const meter = fresh();
    await meter.check();
    const streams = ["one", "two", "three", "four"];
    const ask = async (asking: string[]) => {
      for (const stream of asking)
        expect(await meter.issue("a", stream, streams.filter((other) => other !== stream))).toEqual(given);
    };
    // Each takes its next one, and the last but one is revoked, until one place is left.
    await ask(streams);
    await tooLate(meter);
    await ask(streams);
    await tooLate(meter);
    await ask(streams.slice(1));
    expect(world.issued).toHaveLength(MAX_HELD - 1);
    const answers = await Promise.all(["x", "y"].map((stream) => meter.issue("a", stream, streams)));
    expect(answers).toEqual([given, { error: "rate_limited" }]);
    expect(await meter.issue("b")).toEqual(given);
    now += TURN_TTL * 1000 + TAIL;
    await meter.check();
    expect(await meter.issue("a", "stream", [])).toEqual(given);
  });

  it("lets as many sessions as may work stay on the route all day, until the account used its share", async () => {
    const meter = fresh();
    world.making = 0;
    const streams = Array.from({ length: MAX_LIVE }, (_, n) => `stream ${n}`);
    at("2099-01-05T00:00:30Z");
    // plxd leaves the route a minute before a credential ends, and asks for the next one.
    for (; now < Date.parse("2099-01-05T23:55:00Z"); now += TURN_TTL * 1000 - MINUTE) {
      await meter.check();
      for (const stream of streams)
        expect(await meter.issue("a", stream, streams.filter((other) => other !== stream)), `${new Date(now)}`).toEqual(given);
    }
    expect(world.issued).toHaveLength(103 * MAX_LIVE);
    at("2099-01-05T23:59:00Z");
    world.used = [{ hour: "2099-01-05T23:00:00Z", account: "a", into: DAILY_GB * GB }];
    await meter.check();
    expect(await meter.issue("a", "stream 0", streams.slice(1))).toEqual({ error: "daily_limit" });
  });
});

describe("without a count", () => {
  const row = (sum: object, hour: unknown = "2099-01-05T11:00:00Z") => ({ dimensions: { datetimeHour: hour }, sum });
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
    world.used = [{ hour: "2099-01-05T11:00:00Z", into: MONTHLY_GB * GB - UNCOUNTED }];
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
    world.used.push({ hour: "2099-01-06T11:00:00Z", into: UNCOUNTED });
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
    expect(world.queries.at(-1)).toContain('datetime_geq: "2098-12-05T00:00:00Z", datetime_leq: "2099-01-04T12:00:30.000Z"');
  });
});

describe("without the schedule", () => {
  it("reads by its own alarm while a credential works, and sets none at rest", async () => {
    const meter = fresh();
    await meter.check();
    expect(await meter.due()).toBeNull();
    await meter.issue("a");
    expect(await meter.due()).toBe(now + STALE + 1);
    // Each reading puts it off, so it runs only when the schedule doesn't.
    now += MINUTE;
    await meter.check();
    expect(await meter.due()).toBe(now + STALE + 1);
    now += STALE + 1;
    world.used = [{ hour: "2099-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
    expect(await meter.alarm()).toBe(true);
    expect(world.revoked).toEqual(["user-1"]);
    expect(await meter.due()).toBeNull();
  });

  it("gives out none once the usage token is gone, though the last reading is recent", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "one", []);
    await meter.deploy({ TURN_USAGE_TOKEN: undefined });
    expect(await meter.issue("b")).toEqual({ error: "unavailable" });
    // Nor the one whose session is over.
    expect(await meter.issue("a", "two", [])).toEqual({ error: "unavailable" });
    expect(world.issued).toHaveLength(1);
  });

  it("revokes every credential once the usage token is gone, and keeps trying", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a");
    await meter.deploy({ TURN_USAGE_TOKEN: undefined });
    world.queries = [];
    world.status.revoke = 500;
    expect(await meter.due()).toBe(now + STALE + 1);
    now += STALE + 1;
    await meter.alarm();
    expect(await meter.due()).toBe(now + MINUTE);
    world.status.revoke = 204;
    now += MINUTE;
    await meter.alarm();
    expect(world.revoked).toEqual(["user-1"]);
    expect(await meter.due()).toBeNull();
    expect(world.queries).toEqual([]);
  });

  it.each([200, 500])("drops a password within 10 minutes, with readings that answer %i", async (usage) => {
    const meter = fresh();
    await meter.check();
    // So that an alarm comes just before the password may go, which is the longest it can stay.
    now += 31_000;
    await meter.issue("a");
    const issued = now;
    world.status = { ...world.status, usage, revoke: 500 };
    while ((await meter.stored()).includes("secret-1")) {
      const due = await meter.due();
      expect(due).not.toBeNull();
      now = due!;
      await meter.alarm();
    }
    expect(now - issued).toBeLessThan(10 * MINUTE);
  });
});

describe("a call to Cloudflare", () => {
  it.each(["answered", "refused"])("leaves nothing that keeps the meter loaded, once it's %s", async (how) => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "stream", []);
    await tooLate(meter);
    if (how === "refused") world.status = { usage: 500, issue: 500, revoke: 500 };
    // Each of the three calls.
    expect(await meter.issue("a", "stream", [])).toEqual(how === "answered" ? given : { error: "failed" });
    await meter.check();
    const asked = performance.now();
    await meter.unload();
    expect(performance.now() - asked).toBeLessThan(1_000);
  }, 10_000);

  it("ends at its time limit while its body is read too", async () => {
    // Headers at once, and a body that never comes.
    vi.stubGlobal("fetch", async (_: string, { signal }: RequestInit) => {
      const start = (body: ReadableStreamDefaultController) =>
        signal!.addEventListener("abort", () => body.error(signal!.reason));
      return new Response(new ReadableStream({ start }), { status: 201 });
    });
    const logged = vi.spyOn(console, "log");
    expect(await turnCredential({ ...testEnv, ...TURN_SECRETS }, "a")).toBeNull();
    expect(logged).toHaveBeenCalledWith(JSON.stringify({ event: "turn_failed", error: "TimeoutError" }));
  });
});

describe("a computer whose session is over", () => {
  const user = (n: number, ttl = TURN_TTL) => ({ username: `user-${n}`, credential: `secret-${n}`, ttl });

  it("gets that session's credential for its next one, with 8 minutes left or more", async () => {
    const meter = fresh();
    // Room for one, so it's the same place each time.
    world.used = [{ hour: "2099-01-05T11:00:00Z", into: MONTHLY_GB * GB - 2 * UNCOUNTED + 1 }];
    await meter.check();
    expect(await meter.issue("a", "first", [])).toEqual(user(1));
    const ends = now + TURN_TTL * 1000;
    now += MINUTE;
    await meter.check();
    // The first is still open, so nothing is free.
    expect(await meter.issue("a", "second", ["first"])).toEqual({ error: "monthly_limit" });
    expect(await meter.issue("a", "second", [])).toEqual(user(1, TURN_TTL - 60));
    // Its own, when only its route was over.
    expect(await meter.issue("a", "second", [])).toEqual(user(1, TURN_TTL - 60));
    expect(await meter.live()).toEqual(["second"]);
    now = ends - REUSE;
    await meter.check();
    expect(await meter.issue("a", "third", [])).toEqual(user(1, REUSE / 1000));
    expect(world.revoked).toEqual([]);
    now += 1;
    expect(await meter.issue("a", "fourth", [])).toEqual({ error: "monthly_limit" });
    expect(world.revoked).toEqual(["user-1"]);
    // Its place is free 6 minutes after its own end, as if it had never been handed on.
    for (const [time, answer] of [[ends + TAIL - 1, { error: "monthly_limit" }], [ends + TAIL, user(2)]] as const) {
      now = time;
      await meter.check();
      expect(await meter.issue("a", "fifth", [])).toEqual(answer);
    }
  });

  it("gets the newest of several, and those with too little left are revoked", async () => {
    const meter = fresh();
    await meter.check();
    // At 8 minutes they have 7, 11 and 13 left.
    for (const [stream, wait] of [["one", 4], ["two", 2], ["three", 2]] as const) {
      await meter.issue("a", stream);
      now += wait * MINUTE;
      await meter.check();
    }
    expect(await meter.issue("a", "next", [])).toEqual(user(3, 13 * 60));
    await expect.poll(() => world.revoked).toEqual(["user-1"]);
    expect(await meter.live()).toEqual(["two", "next"]);
  });

  it("never gets another computer's or another account's", async () => {
    const meter = fresh();
    await meter.check();
    expect(await meter.issue("a", "one", [], "laptop")).toEqual(user(1));
    expect(await meter.issue("a", "two", [], "desktop")).toEqual(user(2));
    // The laptop moved to another account.
    expect(await meter.issue("b", "three", [], "laptop")).toEqual(user(3));
    expect(world.revoked).toEqual(["user-1"]);
  });

  it("gets no more than one session's when two ask at once", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "old");
    now += 8 * MINUTE;
    await meter.check();
    for (const stream of ["one", "two"]) await meter.issue("a", stream);
    // The old one has too little left, and Cloudflare takes its time to revoke it.
    world.status.revoke = 0;
    const streams = ["three", "four", "five"];
    const answers = await Promise.all(streams.map((stream) => meter.issue("a", stream, streams)));
    expect(answers.map((answer) => "username" in answer && answer.username).sort()).toEqual(["user-2", "user-3", "user-4"]);
  });

  it("gets none that a limit ended, even when Cloudflare couldn't revoke it", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "one", []);
    world.status.revoke = 500;
    world.used = [{ hour: "2099-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
    now += MINUTE;
    await meter.check();
    expect(await meter.live()).toEqual(["one"]);
    // As if the month had room again.
    await meter.deploy({ TURN_MONTHLY_GB: "2000" });
    expect(await meter.issue("a", "two", [])).toEqual(user(2));
  });

  it("gets none past the account's day, or without a recent reading", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "one", []);
    now += STALE + 1;
    expect(await meter.issue("a", "two", [])).toEqual({ error: "unavailable" });
    world.used = [{ hour: "2099-01-05T12:00:00Z", account: "a", into: DAILY_GB * GB }];
    // The reading is saved, and the revoke waits for Cloudflare.
    world.status.revoke = 0;
    const check = meter.check();
    await expect.poll(meter.stored).toContain('"over":["a"]');
    expect(await meter.issue("a", "two", [])).toEqual({ error: "daily_limit" });
    await check;
  });

  it("gets it after the meter was unloaded", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "one", []);
    await meter.unload();
    expect(await meter.issue("a", "two", [])).toEqual(user(1));
  });

  it("is what a password is stored for, and no log line has one", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error")];
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "one", []);
    now += TURN_TTL * 1000 - REUSE;
    await meter.check();
    expect(await meter.stored()).toContain("secret-1");
    now += 1;
    await meter.check();
    expect(await meter.stored()).toContain("user-1");
    expect(await meter.stored()).not.toContain("secret-1");
    // One that a limit ends, though Cloudflare refuses to revoke it.
    await meter.issue("b", "two", []);
    world.status.revoke = 500;
    world.used = [{ hour: "2099-01-05T12:00:00Z", account: "b", into: DAILY_GB * GB }];
    now += 1;
    await meter.check();
    expect(await meter.live()).toContain("two");
    expect(await meter.stored()).not.toContain("secret-2");
    const lines = JSON.stringify(logs.map((log) => log.mock.calls));
    expect(lines).toContain("turn_usage");
    expect(lines).not.toContain("secret-");
  });

  it.each([2, 3])("is never refused when %i sessions drop together every minute for an hour", async (sessions) => {
    const meter = fresh();
    world.making = 0;
    for (let minute = 0; minute < 60; minute++, now += MINUTE) {
      await meter.check();
      const streams = Array.from({ length: sessions }, (_, n) => `${n} at ${minute}`);
      const answers = await Promise.all(streams.map((stream) => meter.issue("a", stream, streams)));
      expect(answers, `minute ${minute}`).toEqual(streams.map(() => ({ ...given, ttl: expect.any(Number) })));
    }
    // A new one for each every 8 minutes.
    expect(world.issued).toHaveLength(8 * sessions);
  });
});

describe("a credential that was replaced", () => {
  it("still counts when Cloudflare couldn't revoke it", async () => {
    const meter = fresh();
    await meter.check();
    world.status.revoke = 500;
    for (let round = 1; round <= MAX_LIVE / 2; round++) {
      if (round > 1) await tooLate(meter);
      expect(await meter.issue("a", "one", ["two"])).toEqual(given);
      expect(await meter.issue("a", "two", ["one"])).toEqual(given);
    }
    expect(await meter.issue("a", "three", ["one", "two"])).toEqual({ error: "rate_limited" });
  });

  it("holds its part of the month until its own end and its last packets, though it was revoked", async () => {
    const meter = fresh();
    world.used = [{ hour: "2099-01-05T11:00:00Z", into: MONTHLY_GB * GB - 2 * UNCOUNTED }];
    await meter.check();
    const last = now + TURN_TTL * 1000 + TAIL;
    for (let n = 0; n < 2; n++) {
      expect(await meter.issue("a", "stream", [])).toEqual(given);
      await tooLate(meter);
    }
    expect(await meter.issue("a", "stream", [])).toEqual({ error: "monthly_limit" });
    expect(world.revoked).toEqual(["user-1", "user-2"]);
    for (const [time, answer] of [[last - 1, { error: "monthly_limit" }], [last, given]] as const) {
      now = time;
      await meter.check();
      expect(await meter.issue("a", "stream", [])).toEqual(answer);
    }
  });

  it("doesn't keep plxd waiting past its 6 s when Cloudflare is silent", async () => {
    const meter = fresh();
    await meter.check();
    await meter.issue("a", "stream", []);
    await tooLate(meter);
    world.status = { ...world.status, revoke: 0, issue: 0 };
    const asked = performance.now();
    expect(await meter.issue("a", "stream", [])).toEqual({ error: "failed" });
    expect(performance.now() - asked).toBeLessThan(5_500);
  }, 10_000);
});

it("tries again to end a credential that Cloudflare couldn't", async () => {
  const meter = fresh();
  await meter.check();
  await meter.issue("a", "stream");
  world.used = [{ hour: "2099-01-05T12:00:00Z", into: MONTHLY_GB * GB }];
  world.status.revoke = 500;
  await meter.check();
  expect(await meter.live()).toEqual(["stream"]);
  world.status.revoke = 204;
  await meter.check();
  expect(world.revoked).toEqual(["user-1"]);
});

it("takes its limits from the Worker's vars, and a limit it can't read is no route", async () => {
  world.used = [{ hour: "2099-01-05T11:00:00Z", account: "a", into: 2 * GB }];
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
  for (const holder of [account, "another"]) await meter.issue(holder);
  await meter.check();
  world.used = [{ hour: "2099-01-05T12:00:00Z", account, into: MONTHLY_GB * GB }];
  now += MINUTE;
  await meter.check();
  world.usage = { errors: [{ message: `no access to ${account}` }] };
  now += STALE + 1;
  await meter.check();
  const said = lines.filter((line) => line.startsWith('{"event":"turn_usage"')).map((line) => JSON.parse(line));
  expect(said).toMatchObject([
    { route: "open", month_gb: 0, month_limit_gb: MONTHLY_GB, credentials: 0, places_used: 0, places: 42 },
    { route: "open", credentials: 2, places_used: 2, places: 42 },
    { route: "closed", why: "monthly_limit", month_gb: MONTHLY_GB, accounts_past_day: 1, credentials: 0, places_used: 2, places: 0, revoked: 2 },
    { route: "closed", why: "unread" },
  ]);
  expect(lines.join("\n")).toContain("Cloudflare refused: no access to [cut]");
  for (const secret of [account, "user-1", "secret-1", "usage-token", "cloudflare-account"])
    expect(lines.join("\n")).not.toContain(secret);
});

describe("how full the route was", () => {
  /** What the next check prints, a row for each day: its date, most places, refusals, and GB. */
  const days = async (meter: ReturnType<typeof fresh>) => {
    const log = vi.spyOn(console, "log");
    await meter.check();
    const table = log.mock.calls.map(([line]) => String(line)).find((line) => line.startsWith("turn_usage by day"))!;
    log.mockRestore();
    const [head, ...rows] = table.split("\n").slice(1);
    expect(head).toBe(" UTC day     most places      refused           GB");
    return rows.map((row) => row.trim().split(/ +/));
  };

  it("is each day's most places, refusals for lack of one, and GB both ways", async () => {
    const meter = fresh();
    at("2099-01-04T12:00:00Z");
    world.used = [{ hour: "2099-01-04T11:00:00Z", into: MONTHLY_GB * GB - 3 * UNCOUNTED }];
    expect(await days(meter)).toEqual([["2099-01-04", "0", "0", "837.00"]]);
    at("2099-01-05T12:00:00Z");
    world.used.push({ hour: "2099-01-05T11:00:00Z", account: "past its day", into: 0.5 * GB, out: 0.25 * GB });
    await meter.check();
    for (const account of ["a", "b"]) expect(await meter.issue(account)).toEqual(given);
    for (const account of ["c", "d", "e"]) expect(await meter.issue(account)).toEqual({ error: "monthly_limit" });
    expect(await meter.issue("past its day")).toEqual({ error: "daily_limit" });
    expect(await days(meter)).toEqual([["2099-01-05", "2", "3", "0.75"], ["2099-01-04", "0", "0", "837.00"]]);
    // Once the places are free again, the day keeps its most.
    now += TURN_TTL * 1000 + TAIL;
    await meter.check();
    await meter.issue("a");
    expect((await days(meter))[0]).toEqual(["2099-01-05", "2", "3", "0.75"]);
  });

  it("is kept for 31 days", async () => {
    const meter = fresh();
    for (let day = 0; day < 31; day++, now += DAY) await meter.check();
    now -= DAY;
    expect(await days(meter)).toHaveLength(31);
    expect(await meter.stored()).toContain('"2099-01-05":{"most"');
    now += DAY;
    const kept = await days(meter);
    expect(kept).toHaveLength(31);
    expect(kept.at(-1)![0]).toBe("2099-01-06");
    expect(await meter.stored()).not.toContain('"2099-01-05":{"most"');
  });

  it("outlives a restart, without a write for each refusal of a route that is always full", async () => {
    const meter = fresh();
    world.used = [{ hour: "2099-01-05T11:00:00Z", into: MONTHLY_GB * GB - UNCOUNTED }];
    await meter.check();
    await meter.issue("a");
    await meter.check();
    const refuse = async (times: number) => {
      for (let n = 0; n < times; n++) expect(await meter.issue("b")).toEqual({ error: "monthly_limit" });
    };
    await refuse(1);
    await meter.unload();
    await refuse(100);
    // The 101st isn't saved yet.
    expect(await meter.stored()).toContain('{"most":1,"refused":100}');
    await refuse(98);
    expect(await meter.stored()).toContain('{"most":1,"refused":100}');
    await refuse(1);
    expect(await meter.stored()).toContain('{"most":1,"refused":200}');
    await refuse(1);
    // The next check saves the rest.
    expect((await days(meter))[0]!.slice(1, 3)).toEqual(["1", "201"]);
    await meter.unload();
    expect((await days(meter))[0]!.slice(1, 3)).toEqual(["1", "201"]);
  });

  describe("reaches the relay's owner by email", () => {
    type Email = { from: string; to: string; subject: string; text: string };
    /** A meter with room for `places`, and what it tried to send. Each try ends as `answer` does. */
    const mailing = (places = 42, vars: Record<string, string> = {}) => {
      world.making = 0;
      world.used = [{ hour: "2099-01-05T00:00:00Z", into: MONTHLY_GB * GB - places * UNCOUNTED }];
      const mail = { tries: [] as Email[], answer: async () => {} };
      const send = async (email: Email) => {
        mail.tries.push(email);
        await mail.answer();
        return { messageId: "1" };
      };
      return { mail, meter: fresh({ TURN_NOTICES: { send }, ...vars }) };
    };
    const take = async (meter: ReturnType<typeof fresh>, places: number) => {
      for (let n = 0; n < places; n++) expect(await meter.issue(`account ${crypto.randomUUID()}`)).toEqual(given);
    };
    const fails = () => Promise.reject(new Error("no email today"));
    const never = () => new Promise<void>(() => {});

    it("once a day, from 32 of 42 places", async () => {
      const { mail, meter } = mailing();
      await meter.check();
      await take(meter, 31);
      await meter.check();
      expect(mail.tries).toEqual([]);
      await take(meter, 1);
      await meter.check();
      expect(mail.tries).toHaveLength(1);
      const [{ to, subject, text }] = mail.tries as [Email];
      expect(to).toBe("support@parallax.codes");
      expect(subject).toBe("Parallax Relay: the fast route had 32 places taken, of 42");
      expect(text).toContain("The last 31 days used 18 GB of 900.");
      expect(text).toContain(" 2099-01-05           32            0        18.00");
      expect(text).not.toContain("account ");
      // Not on the next check, nor after a restart, nor for more places.
      now += MINUTE;
      await meter.check();
      await meter.unload();
      await take(meter, 5);
      await meter.check();
      expect(mail.tries).toHaveLength(1);
      // The next day counts from what is taken then.
      at("2099-01-06T12:00:00Z");
      await meter.check();
      expect(mail.tries).toHaveLength(1);
      await take(meter, 32);
      await meter.check();
      expect(mail.tries).toHaveLength(2);
    });

    it("sooner when the month leaves fewer places, and not when none was taken", async () => {
      const { mail, meter } = mailing(4);
      await meter.check();
      await take(meter, 2);
      await meter.check();
      expect(mail.tries).toEqual([]);
      await take(meter, 1);
      await meter.check();
      expect(mail.tries).toHaveLength(1);
      // The month is used up, and nobody has a place.
      at("2099-01-06T12:00:00Z");
      world.used.push({ hour: "2099-01-05T12:00:00Z", into: 4 * UNCOUNTED });
      await meter.check();
      expect(await meter.issue("a")).toEqual({ error: "monthly_limit" });
      await meter.check();
      expect(mail.tries).toHaveLength(1);
    });

    it("that says so when it's staging's", async () => {
      const { mail, meter } = mailing(1, { REQUIRE_ALLOWED_USERS: "1" });
      await meter.check();
      await take(meter, 1);
      await meter.check();
      expect(mail.tries[0]!.subject).toBe("Parallax Relay (staging): the fast route had 1 places taken, of 1");
    });

    it("through production's binding, which allows only that address", async () => {
      const errors = vi.spyOn(console, "error");
      const meter = fresh({ TURN_NOTICES: testEnv.TURN_NOTICES, TURN_MONTHLY_GB: "21" });
      await meter.check();
      await take(meter, 1);
      await meter.check();
      await expect.poll(meter.stored).toContain('"notice",{"day":"2099-01-05","left":0}');
      expect(errors).not.toHaveBeenCalled();
    });

    it("at most three tries a day when it fails, also across a restart", async () => {
      const { mail, meter } = mailing(2);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      mail.answer = fails;
      const checks = async (times: number) => {
        for (let n = 0; n < times; n++, now += MINUTE) await meter.check();
      };
      await checks(1);
      await take(meter, 2);
      await checks(2);
      expect(mail.tries).toHaveLength(2);
      await meter.unload();
      await checks(5);
      expect(mail.tries).toHaveLength(3);
      expect(String(errors.mock.calls)).toContain('"where":"turn_notice"');
      expect(await meter.live()).toHaveLength(2);
      // The next day has its own three, and stops at the first that works.
      at("2099-01-06T12:00:00Z");
      await checks(1);
      await take(meter, 2);
      await checks(1);
      mail.answer = async () => {};
      await checks(5);
      expect(mail.tries).toHaveLength(5);
    });

    it.each([["fails", fails], ["is sent", async () => {}]])("once for a new day when the last day's %s after midnight", async (_, ending) => {
      const { mail, meter } = mailing(2);
      vi.spyOn(console, "error").mockImplementation(() => {});
      at("2099-01-05T23:58:00Z");
      await meter.check();
      await take(meter, 2);
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      mail.answer = () => answered.then(ending);
      await meter.check();
      // None goes out while that one is on its way.
      for (const time of ["2099-01-05T23:59:00Z", "2099-01-06T00:00:10Z"]) {
        at(time);
        await meter.check();
      }
      expect(mail.tries).toHaveLength(1);
      mail.answer = async () => {};
      answer();
      await expect.poll(async () => (await meter.check(), mail.tries)).toHaveLength(2);
      for (let n = 0; n < 3; n++, now += MINUTE) await meter.check();
      expect(mail.tries).toHaveLength(2);
    });

    it("without holding up the meter's alarm when it gets no answer", async () => {
      const { mail, meter } = mailing(2);
      vi.spyOn(console, "error").mockImplementation(() => {});
      mail.answer = never;
      await meter.check();
      await take(meter, 2);
      // No schedule runs. The first alarm sends the email, and the next can't read Cloudflare's count.
      now = (await meter.due())!;
      await meter.alarm();
      expect(mail.tries).toHaveLength(1);
      expect(await meter.stored()).toContain('"notice",{"day":"2099-01-05","left":2}');
      expect(world.revoked).toEqual([]);
      world.status.usage = 500;
      now = (await meter.due())!;
      await meter.alarm();
      expect(world.revoked).toEqual(["user-1", "user-2"]);
    });

    it("again once a try got no answer for 30 s, with no timer left", async () => {
      const { mail, meter } = mailing(1);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      mail.answer = never;
      await meter.check();
      await take(meter, 1);
      // The 30 s take 0.3 here.
      const real = setTimeout;
      vi.stubGlobal("setTimeout", (run: () => void, ms: number) => real(run, ms === 30_000 ? 300 : ms));
      await meter.check();
      await meter.check();
      expect(mail.tries).toHaveLength(1);
      await expect.poll(() => String(errors.mock.calls)).toContain("no answer in time");
      const asked = performance.now();
      await meter.unload();
      expect(performance.now() - asked).toBeLessThan(1_000);
      mail.answer = async () => {};
      await meter.check();
      expect(mail.tries).toHaveLength(2);
    });
  });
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
