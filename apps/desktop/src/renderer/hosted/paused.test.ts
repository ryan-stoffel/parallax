import { afterEach, expect, test, vi } from "vite-plus/test";

import { askRelay, Paused } from "./paused";

afterEach(() => vi.unstubAllGlobals());

const TRACE = "/cdn-cgi/trace";
const ok = (body = "") => new Response(body);

/** Asks a relay whose address answers each request the page makes, by its path, as `answer` says. */
const ask = (answer: (path: string, asked: number) => Response | undefined) => {
  let asked = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    const found = answer(new URL(url).pathname, ++asked);
    // What a page gets for an answer with no CORS headers, and for none at all.
    if (!found) throw new TypeError("Failed to fetch");
    return found;
  });
  return askRelay("https://relay.test", "/v1/hosts", { headers: { Authorization: "Bearer t" } });
};

test("the relay's own paused answer says paused, and so does Cloudflare's in its place, with any status", async () => {
  await expect(ask(() => new Response('{"error":"paused"}', { status: 500 }))).rejects.toThrow(
    Paused,
  );
  // With no CORS headers, as Cloudflare's sample of the page has none, and with them.
  await expect(ask((path) => (path === TRACE ? ok() : undefined))).rejects.toThrow(Paused);
  for (const status of [403, 429, 500, 503, 530])
    await expect(
      ask(() => new Response("error code: 1103\n", { status })),
      `${status}`,
    ).rejects.toThrow(Paused);
});

test("a network that comes back, goes, or never was there isn't a pause", async () => {
  const healthy = (path: string) => (path === TRACE ? ok() : new Response("{}", { status: 401 }));
  // The relay is well, and the network is down for the page's first requests.
  for (const down of [1, 2])
    await expect(
      ask((path, asked) => (asked <= down ? undefined : healthy(path))),
      `back after ${down}`,
    ).rejects.toThrow("Failed to fetch");
  // Back for the first check, then gone again.
  await expect(ask((path, asked) => (asked === 2 ? healthy(path) : undefined))).rejects.toThrow(
    "Failed to fetch",
  );
});

test("a filter's block page, which the page can't read at any address there, isn't a pause", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    // It answers every path, and only a request that gives up reading the answer sees that it did.
    if (init.mode === "no-cors") return Response.error();
    throw new TypeError("Failed to fetch");
  });
  await expect(askRelay("https://relay.test", "/v1/hosts", {})).rejects.toThrow("Failed to fetch");
});

test("any other refusal goes to the caller, unread", async () => {
  const other = await ask(() => new Response('{"error":"unfinished"}', { status: 500 }));
  expect([other.status, await other.json()]).toEqual([500, { error: "unfinished" }]);
});
