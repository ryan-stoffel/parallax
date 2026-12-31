import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { Duplex } from "node:stream";

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { startProxy, type Open } from "./localhostProxy";

const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
const closing: (() => void)[] = [];

/** Listens on a free port, until the test ends. */
async function serve<T extends ReturnType<typeof createTcpServer>>(server: T): Promise<T> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => sockets.add(socket));
  closing.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return server;
}

// Against a real site on this computer, in place of the other one's.
let site: Server;
let heard: IncomingMessage[];
let answer: RequestListener;
let opened: number[];
let open: Open;
beforeEach(async () => {
  opened = [];
  heard = [];
  answer = (_asked, response) => response.end("hello");
  site = await serve(
    createServer((asked, response) => {
      heard.push(asked);
      answer(asked, response);
    }),
  );
  open = openTo(site);
});
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

/** Connects to `server` whatever port is asked for, but nothing is on 1234. */
const openTo =
  (server: { address(): unknown }): Open =>
  (port) =>
    new Promise((resolve, reject) => {
      opened.push(port);
      if (port === 1234) return reject(new Error("nothing there"));
      const socket = connect(portOf(server), "127.0.0.1", () => resolve(socket));
    });

type Answer = { status: number | string | undefined; body?: string; headers?: IncomingHttpHeaders };

/** Sends one request, and resolves to its answer, or why it has none. */
const send = (
  port: number,
  path: string,
  headers: OutgoingHttpHeaders = {},
  method = "GET",
  body = "",
) =>
  new Promise<Answer>((resolve) =>
    request({ host: "127.0.0.1", port, path, headers, method, agent: false }, (answer) => {
      let text = "";
      answer
        .on("data", (bytes) => (text += String(bytes)))
        .on("end", () =>
          resolve({ status: answer.statusCode, body: text, headers: answer.headers }),
        );
    })
      .on("connect", ({ statusCode }, socket) => {
        socket.destroy();
        resolve({ status: statusCode });
      })
      .on("error", (error: NodeJS.ErrnoException) => resolve({ status: error.code }))
      .end(body),
  );

/** Whether `port` takes connections on any address of this computer's but 127.0.0.1. */
async function takesOthers(port: number) {
  const others = Object.values(networkInterfaces())
    .flatMap((held) => held ?? [])
    .filter(
      ({ address, family }) =>
        address === "::1" || (family === "IPv4" && !address.startsWith("127")),
    );
  const took = await Promise.all(
    others.map(
      ({ address }) =>
        new Promise<boolean>((resolve) => {
          const socket = connect(port, address, () => resolve(true));
          socket.on("error", () => resolve(false)).setTimeout(1000, () => resolve(false));
          closing.push(() => socket.destroy());
        }),
    ),
  );
  return took.includes(true);
}

const login = ["parallax", "for-this-test"].join(":");
const known = { "proxy-authorization": `Basic ${btoa(login)}` };
const nowhere = async () => [];

test("the proxy carries a request to the site as the page sent it, without its own login", async () => {
  const { port } = await startProxy(open, nowhere, login);
  let size = 0;
  answer = (asked, response) =>
    asked.on("data", (bytes: Buffer) => (size += bytes.length)).on("end", () => response.end());
  const body = "x".repeat(100_000);
  const page = { ...known, host: "localhost:5173", "x-own": "1" };
  expect((await send(port, "http://localhost:5173/a?b=c", page, "POST", body)).status).toBe(200);
  expect(opened).toEqual([5173]);
  expect(heard[0]).toMatchObject({ method: "POST", url: "/a?b=c" });
  expect(heard[0]!.headers).toMatchObject({ host: "localhost:5173", "x-own": "1" });
  expect(heard[0]!.headers).not.toHaveProperty("proxy-authorization");
  expect(size).toBe(100_000);
  // A stopped server's connection just ends, which a page waiting for it takes as down.
  expect((await send(port, "http://localhost:1234/", known)).status).toBe("ECONNRESET");
});

test("the proxy opens nothing without its login, and listens on this computer alone", async () => {
  const { port } = await startProxy(open, nowhere, login);
  const wrong = { "proxy-authorization": `Basic ${btoa("parallax:guess")}` };
  for (const headers of [{}, wrong]) {
    expect((await send(port, "http://localhost:5173/", headers)).status).toBe(407);
    expect((await send(port, "localhost:5173", headers, "CONNECT")).status).toBe(407);
  }
  expect(opened).toEqual([]);
  expect((await send(port, "localhost:5173", known, "CONNECT")).status).toBe(200);
  expect(opened).toEqual([5173]);
  expect(await takesOthers(port)).toBe(false);
});

test("a page reaches the other computer's loopback, and nothing of this one's by any name", async () => {
  const here = await serve(createServer((_asked, response) => response.end("here")));
  const reached = vi.fn();
  here.on("connection", reached);
  const names: Record<string, string[]> = {
    "loopback.test": ["127.0.0.1"],
    "mixed.test": ["93.184.216.34", "127.0.0.1"],
    "six.test": ["::1"],
    "mapped.test": ["::ffff:127.0.0.1"],
    "any.test": ["0.0.0.0"],
    "lan.test": ["192.168.1.2"],
    "own.test": Object.values(networkInterfaces()).flatMap((held) => held!.map((h) => h.address)),
    "gone.test": [],
  };
  const { port } = await startProxy(open, async (name) => names[name]!, login);
  const addresses = ["127.0.0.2", "[::ffff:127.0.0.1]", "192.168.1.2"];
  for (const host of [...Object.keys(names), ...addresses]) {
    const at = `${host}:${portOf(here)}`;
    expect((await send(port, `http://${at}/`, known)).status, at).toBe("ECONNRESET");
    expect((await send(port, at, known, "CONNECT")).status, at).toBe(502);
  }
  expect(reached).not.toHaveBeenCalled();
  expect(opened).toEqual([]);
  // The last two are what a server on every address prints as its own.
  for (const host of ["localhost", "app.localhost", "127.0.0.1", "[::1]", "0.0.0.0", "[::]"])
    expect((await send(port, `http://${host}:5173/`, known)).body).toBe("hello");
});

/** The bytes of an answer. */
const says = (body: string) => `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`;

/**
 * A proxy to a site that answers each request with its connection's number, over streams that aren't
 * TCP sockets, as the tunnel's aren't. It answers before it reads a request's body. `after` is what
 * the site says right behind its next answer: in the same bytes, or the next ones. With `leaves`, it
 * then says no more. `taken` counts the bytes it read. Its connections close late and with an error,
 * as Node's wrapped streams do. The clock stands still.
 */
async function outspoken() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  closing.push(() => vi.useRealTimers());
  const sites: Duplex[] = [];
  const after = { same: "", next: "", leaves: false };
  const taken = { bytes: 0 };
  const { port } = await startProxy(
    async () => {
      const mine = sites.length + 1;
      const site = new Duplex({
        allowHalfOpen: false,
        read() {},
        write(bytes: Buffer, _encoding, done) {
          taken.bytes += bytes.length;
          if (!/^(GET|POST) /.test(String(bytes))) return done();
          const { same, next } = after;
          Object.assign(after, { same: "", next: "" });
          site.push(says(`answer ${mine}`) + same);
          if (next) site.push(next);
          if (after.leaves) site.push(null);
          done();
        },
        destroy: (_error, done) => void setImmediate(done, new Error("gone")),
      });
      sites.push(site);
      return Object.assign(site, { ref: () => site });
    },
    nowhere,
    login,
  );
  const get = async (host = "localhost:5173") => (await send(port, `http://${host}/`, known)).body;
  const post = async (body: string, headers: OutgoingHttpHeaders = {}) =>
    (await send(port, "http://localhost:5173/", { ...known, ...headers }, "POST", body)).body;
  return { port, sites, after, taken, get, post };
}

/** Connects to the proxy as a browser, and sends the head of a POST with `size` bytes to come. */
function startPost(port: number, size: number): Socket {
  const browser = connect(port, "127.0.0.1");
  closing.push(() => browser.destroy());
  const headers = { Host: "localhost:5173", ...known, "Content-Length": size };
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  browser.write(`POST http://localhost:5173/ HTTP/1.1\r\n${lines.join("")}\r\n`);
  return browser;
}

/** Resolves once `browser` has read "answer 1". */
const answered = (browser: Socket) =>
  new Promise<void>((resolve) => {
    let text = "";
    browser.on("data", (bytes) => (text += String(bytes)).includes("answer 1") && resolve());
    browser.resume();
  });

test("a connection is used again for the same host and port only, and not after its time", async () => {
  const { get } = await outspoken();
  expect([await get(), await get()]).toEqual(["answer 1", "answer 1"]);
  expect(await get("a.localhost:5173")).toBe("answer 2");
  expect(await get("localhost:5174")).toBe("answer 3");
  // Its time starts over with each request.
  for (let n = 0; n < 2; n++) {
    vi.advanceTimersByTime(3000);
    expect(await get()).toBe("answer 1");
  }
  vi.advanceTimersByTime(4000);
  expect(await get()).toBe("answer 4");
});

test("a connection that carried a request's body isn't used again", async () => {
  const { get, post } = await outspoken();
  expect([await post(""), await get()]).toEqual(["answer 1", "answer 1"]);
  expect([await post("a"), await get()]).toEqual(["answer 1", "answer 2"]);
  const chunked = { "transfer-encoding": "chunked" };
  expect([await post("a", chunked), await get()]).toEqual(["answer 2", "answer 3"]);
});

test("a site's connection ends with the browser's, also when it answered before the end", async () => {
  const { port, sites } = await outspoken();
  const browser = startPost(port, 9);
  browser.write("half");
  await answered(browser);
  expect(sites[0]!.destroyed).toBe(false);
  browser.destroy();
  await new Promise((resolve) => sites[0]!.on("close", resolve));
});

test.each([
  ["reads on", false],
  ["leaves", true],
])(
  "a large upload to a site that answers first and then %s gets its answer",
  async (_then, leaves) => {
    const { port, sites, after, taken } = await outspoken();
    after.leaves = leaves;
    const size = 5_000_000;
    // A browser reads the answer once it has sent everything.
    const browser = startPost(port, size).pause();
    await new Promise((sent) => browser.write(Buffer.alloc(size), sent));
    await answered(browser);
    if (!sites[0]!.destroyed) await new Promise((closed) => sites[0]!.on("close", closed));
    if (!leaves) expect(taken.bytes).toBeGreaterThan(size);
  },
);

test("a connection on which the site speaks out of turn isn't used again", async () => {
  const { sites, after, get } = await outspoken();
  after.same = says("unasked");
  expect([await get(), await get()]).toEqual(["answer 1", "answer 2"]);
  after.next = says("unasked");
  expect([await get(), await get()]).toEqual(["answer 2", "answer 3"]);
  sites[2]!.push(says("unasked"));
  expect(await get()).toBe("answer 4");
  expect(sites.map((site) => site.destroyed)).toEqual([true, true, true, false]);
});
