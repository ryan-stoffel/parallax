import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState } from "../preload/bridge";
import { ErrorCodes, PORT_WINDOW } from "../protocol/generated/protocol";
import type { Connection } from "./connection";
import { LocalhostTunnel } from "./localhostTunnel";

type Second = Parameters<Connection["second"]>[0];

/** A connection made for ports, whose plxd the test plays. */
class FakeLink {
  sent: [string, { stream: number; data?: string; bytes?: number }][] = [];
  answer: object = { result: {} };
  start = vi.fn();
  dispose = vi.fn();
  request = vi.fn(async () => this.answer);
  constructor(readonly told: Second) {}
  notifyPort(method: string, params: { stream: number }) {
    this.sent.push([method, params]);
  }
  /** The bytes sent to the site so far. */
  bytes = () =>
    this.sent.reduce((n, [, { data }]) => n + Buffer.from(data ?? "", "base64").length, 0);
  count = (method: string) => this.sent.filter(([sent]) => sent === method).length;
  up = () => this.told.onState({ status: "connected" } as ConnectionState);
  drop = () => this.told.onState({ status: "failed" } as ConnectionState);
}

let links: FakeLink[];
let over: AbortController;
let host: Connection;
let tunnel: LocalhostTunnel;
beforeEach(() => {
  vi.useFakeTimers();
  links = [];
  over = new AbortController();
  host = {
    state: { status: "connected", capabilities: { localhostSites: {} } },
    disposed: over.signal,
    second: (told: Second) => {
      const link = new FakeLink(told);
      links.push(link);
      return link;
    },
  } as unknown as Connection;
  tunnel = new LocalhostTunnel(() => host);
});
afterEach(() => vi.useRealTimers());

/** A stream open to port 5173, and the connection it's on. */
async function open() {
  const opening = tunnel.open(5173);
  const link = links.at(-1)!;
  link.up();
  return { site: await opening, link };
}

/** Asks for `port`, which doesn't open, and passes the time it may take to say so. */
async function refused(state: string, port = 5173) {
  const opening = expect(tunnel.open(port)).rejects.toMatchObject({ state });
  await vi.advanceTimersByTimeAsync(1000);
  await opening;
}

test("a stream sends no more than its window until plxd passes some on", async () => {
  const { site, link } = await open();
  site.write(Buffer.alloc(PORT_WINDOW * 2));
  expect(link.bytes()).toBe(PORT_WINDOW);
  link.told.onPort("port/ack", { stream: 1, bytes: 1000 });
  expect(link.bytes()).toBe(PORT_WINDOW + 1000);
});

test("bytes nobody reads aren't acknowledged, so the site waits, and other streams don't", async () => {
  const { site, link } = await open();
  const other = await tunnel.open(5173);
  const data = Buffer.alloc(32 * 1024).toString("base64");
  const fill = (stream: number) => {
    for (let n = 0; n < PORT_WINDOW; n += 32 * 1024)
      link.told.onPort("port/data", { stream, data });
  };
  other.resume();
  await vi.advanceTimersByTimeAsync(0);
  fill(1);
  fill(2);
  await vi.advanceTimersByTimeAsync(0);
  const acked = (stream: number) =>
    link.sent.reduce((n, [, p]) => n + (p.stream === stream ? (p.bytes ?? 0) : 0), 0);
  expect(acked(2)).toBe(PORT_WINDOW);
  expect(acked(1)).toBeLessThan(PORT_WINDOW);
  site.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(acked(1)).toBe(PORT_WINDOW);
});

test.each([
  ["localhostSitesOff", ErrorCodes.ParallaxError, "off"],
  ["localhostSitesLimit", ErrorCodes.ParallaxError, "limit"],
  ["localhostSitesFull", ErrorCodes.ParallaxError, "full"],
  ["portClosed", ErrorCodes.ParallaxError, "closed"],
  ["readOnly", ErrorCodes.ParallaxError, "readOnly"],
  [undefined, ErrorCodes.InvalidParams, "refused"],
])("plxd's refusal %s is told as itself", async (kind, code, state) => {
  const opening = tunnel.open(5173);
  links[0]!.answer = { error: { code, message: "no", ...(kind && { data: { kind } }) } };
  links[0]!.up();
  await expect(opening).rejects.toMatchObject({ state });
});

test("a port below 1024 is refused here, without asking plxd", async () => {
  for (const port of [0, 81, 1023]) await refused("refused", port);
  expect(links).toHaveLength(0);
  const { link } = await open();
  await refused("refused", 81);
  expect(link.request).toHaveBeenCalledOnce();
});

test("a page that keeps asking for ports that don't open waits a second for each answer", async () => {
  const { link } = await open();
  link.answer = { error: { code: ErrorCodes.InvalidParams, message: "no" } };
  // Asks for the next port as soon as it hears of the last.
  let told = 0;
  const ask = (port: number): Promise<void> =>
    tunnel.open(port).then(
      () => {},
      () => (++told < 100 ? ask(port + 1) : undefined),
    );
  void ask(1000);
  await vi.advanceTimersByTimeAsync(0);
  expect(told).toBe(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(told).toBe(31);
  // A port that opens doesn't wait.
  link.answer = { result: {} };
  await tunnel.open(5173);
});

test("a stream whose plxd sends more than the window, or what can't be read, ends", async () => {
  const { site, link } = await open();
  const others = [await tunnel.open(5173), await tunnel.open(5173), await tunnel.open(5173)];
  const data = Buffer.alloc(PORT_WINDOW).toString("base64");
  link.told.onPort("port/data", { stream: 1, data });
  expect(site.destroyed).toBe(false);
  link.told.onPort("port/data", { stream: 1, data: "aGk=" });
  link.told.onPort("port/data", { stream: 2 });
  link.told.onPort("port/ack", { stream: 3, bytes: "many" });
  expect([site, ...others].map((each) => each.destroyed)).toEqual([true, true, true, false]);
  expect(link.count("port/close")).toBe(3);
  // One for a stream that's gone changes nothing, and one that names none ends them all.
  link.told.onPort("port/data", { stream: 1, data: "aGk=" });
  await vi.advanceTimersByTimeAsync(0);
  expect(others[2]!.destroyed).toBe(false);
  link.told.onPort("port/data", undefined);
  await vi.advanceTimersByTimeAsync(0);
  expect(others[2]!.destroyed).toBe(true);
  expect(link.dispose).toHaveBeenCalled();
});

test("a stream that breaks before plxd says it's open is closed there", async () => {
  const opening = tunnel.open(5173);
  links[0]!.told.onPort("port/data", { stream: 1 });
  links[0]!.up();
  await expect(opening).rejects.toMatchObject({ state: "offline" });
  expect(links[0]!.count("port/close")).toBe(1);
});

test("sites that used their share of the day aren't asked for until it's over, or on another route", async () => {
  vi.setSystemTime(Date.UTC(2026, 11, 30, 23));
  const limit = {
    error: { code: ErrorCodes.ParallaxError, data: { kind: "localhostSitesLimit" } },
  };
  const opening = refused("limit");
  links[0]!.answer = limit;
  links[0]!.up();
  await opening;
  await refused("limit");
  expect(links[0]!.request).toHaveBeenCalledOnce();
  tunnel.moved();
  await open();
  links[1]!.answer = limit;
  await refused("limit");
  vi.setSystemTime(Date.UTC(2026, 11, 31));
  links[1]!.answer = { result: {} };
  await tunnel.open(5173);
});

test("a computer that's away, or whose plxd is older, starts no connection", async () => {
  Object.assign(host, { state: { status: "connected", capabilities: {} } });
  await refused("old");
  Object.assign(host, { state: { status: "connecting" } });
  await refused("offline");
  expect(links).toHaveLength(0);
});

test.each([
  ["the connection drops", (link: FakeLink) => link.drop()],
  ["the computer is removed here", () => over.abort()],
])("when %s, its streams end, and the next one connects again", async (_when, end) => {
  const { site, link } = await open();
  const closed = vi.fn();
  site.on("close", closed);
  end(link);
  await vi.advanceTimersByTimeAsync(0);
  expect(closed).toHaveBeenCalledOnce();
  expect(link.dispose).toHaveBeenCalled();
  void tunnel.open(5173).catch(() => {});
  expect(links).toHaveLength(2);
});

test("the connection closes a minute after its last stream does", async () => {
  const { site, link } = await open();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(link.dispose).not.toHaveBeenCalled();
  site.destroy();
  await vi.advanceTimersByTimeAsync(59_000);
  expect(link.count("port/close")).toBe(1);
  expect(link.dispose).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(link.dispose).toHaveBeenCalled();
});

test("after a route change, new streams take a new connection and the old one ends with its last", async () => {
  const { site, link } = await open();
  tunnel.moved();
  await open();
  expect(links).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(link.dispose).not.toHaveBeenCalled();
  site.destroy();
  await vi.advanceTimersByTimeAsync(1);
  expect(link.dispose).toHaveBeenCalled();
});
