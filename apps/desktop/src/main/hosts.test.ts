import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test, vi } from "vite-plus/test";

import type { ConnectionState, DeviceHost, JoinedDevice } from "../preload/bridge";
import type { AccessState, AccountProof, RelayHost } from "../protocol/generated/protocol";
import type { ConnectionOptions } from "./connection";

// Electron as hosts.ts uses it, and connections the test drives: each answers from `answers`,
// shared by every host, an answer or a function of the params and the connection that makes one,
// and records its retries and whether it was dropped. Main's IPC handlers and app events are kept
// by channel, what it broadcasts by channel, and the `plxd dial` runs it makes are faked.
const fake = vi.hoisted(() => {
  process.env["PLX_CONNECT_PATH"] = "/nonexistent/plx";
  process.env["PLXD_PATH"] = process.execPath;
  const answers = new Map<string, unknown>();
  class FakeConnection {
    state: ConnectionState = { status: "connecting" };
    retry = vi.fn();
    reconnect = vi.fn();
    heartbeat = vi.fn();
    endRest = vi.fn();
    disposed = false;
    constructor(readonly options: ConnectionOptions) {
      made.push(this);
    }
    start() {}
    dispose() {
      this.disposed = true;
    }
    subscribe = vi.fn((_params: unknown, _listener: unknown) => () => {});
    async request(method: string, params?: unknown) {
      const answer = answers.get(method);
      if (typeof answer === "function")
        return (answer as (p: unknown, c: FakeConnection) => unknown)(params, this);
      return answer ?? { error: { code: -32603, message: "timed out" } };
    }
    set(state: ConnectionState) {
      this.state = state;
      this.options.onState(state);
    }
  }
  const made: FakeConnection[] = [];
  return {
    userData: "",
    answers,
    made,
    FakeConnection,
    connect: [] as unknown[],
    sent: new Map<string, unknown>(),
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    appEvents: new Map<string, () => void>(),
    /** Each `plxd dial` run: its arguments and what it read on stdin. */
    dials: [] as { args: string[]; stdin: string }[],
    /** What the next `plxd dial` run prints, a line each, and its exit code. */
    dialOutput: { lines: [] as string[], code: 0 } as {
      lines: string[];
      code: number;
      /** What it writes to stderr, as plxd says why it failed. */
      stderr?: string;
      /** How long it runs before it exits, when not at once. */
      ms?: number;
      /** With this, a `--compare` run: it answers these and ends only on "allow" or "deny". */
      afterAllow?: string[];
    },
    opened: [] as { runner: unknown; params: unknown }[],
    /** Whether a window is on screen. */
    visible: false,
    /** Seconds since someone last used this computer, or what the OS says instead. */
    idle: 0 as number | "locked" | "unknown",
    /** Whether the OS says this computer has a network. */
    online: true,
    /** Whether the account's last refresh couldn't reach Clerk. */
    clerkDown: false,
    /** Whether account and LAN computers get a real `Connection`, over the faked `plxd dial`. */
    realDials: false,
    /** What main last put on the clipboard. */
    clipboard: undefined as string | undefined,
  };
});
vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0",
    getPath: () => fake.userData,
    getAppPath: () => "/repo/apps/desktop",
    on: (event: string, listener: () => void) => fake.appEvents.set(event, listener),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      fake.handlers.set(channel, handler),
    on: (channel: string, handler: (...args: unknown[]) => unknown) =>
      fake.handlers.set(channel, handler),
  },
  powerMonitor: {
    on: (event: string, listener: () => void) => fake.appEvents.set(event, listener),
    getSystemIdleState: (threshold: number) =>
      typeof fake.idle === "string" ? fake.idle : fake.idle < threshold ? "active" : "idle",
  },
  net: { isOnline: () => fake.online },
  clipboard: { writeText: (text: string) => void (fake.clipboard = text) },
}));
vi.mock("./windows", () => ({
  broadcast: (channel: string, value: unknown) => {
    if (channel === "parallax:connect") fake.connect.push(value);
    fake.sent.set(channel, value);
  },
  perWindow: () => new Map(),
  anyWindowVisible: () => fake.visible,
}));
vi.mock("./connection", async (actual) => {
  const real = await actual<typeof import("./connection")>();
  const make = function (options: ConnectionOptions) {
    const dials = fake.realDials && (options.account ?? options.lan);
    return dials ? new real.Connection(options) : new fake.FakeConnection(options);
  };
  return { ...real, Connection: make };
});
vi.mock("./terminal", async (actual) => ({
  ...(await actual<typeof import("./terminal")>()),
  openTerminal: (_sender: unknown, _id: string, runner: unknown, params: unknown) => {
    fake.opened.push({ runner, params });
    return Promise.resolve(undefined);
  },
}));
// `plxd dial`: `--sign-in` streams its lines through spawn, the rest answer through execFile.
vi.mock("node:child_process", async (actual) => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { promisify } = await import("node:util");
  const run = (args: string[]) => {
    const record = { args, stdin: "" };
    fake.dials.push(record);
    return { record, ...fake.dialOutput };
  };
  const spawn = (_file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    const { record, lines, afterAllow, stderr, code, ms } = run(args);
    const trace = options?.env?.["PLXD_CONNECT_TRACE"];
    if (trace) Object.assign(record, { trace });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => {},
    });
    if (stderr) child.stderr.write(stderr);
    const end = (exit: number | null) => {
      child.stdout.end();
      child.emit("close", exit);
    };
    child.stdin.on("data", (chunk: Buffer) => {
      record.stdin += String(chunk);
      if (!afterAllow) return;
      if (String(chunk).includes("deny")) return end(5);
      if (!String(chunk).includes("allow")) return;
      afterAllow.forEach((line) => child.stdout.write(`${line}\n`));
      setTimeout(() => end(code), 10);
    });
    // A line every 10 ms, so a test sees where a sign-in stands between them.
    lines.forEach((line, i) => setTimeout(() => child.stdout.write(`${line}\n`), 10 * i));
    if (!afterAllow) setTimeout(() => end(code), ms ?? 10 * lines.length);
    return child;
  };
  const execFile = Object.assign(() => {}, {
    [promisify.custom]: (_file: string, args: string[]) => {
      const { record, lines, code } = run(args);
      const stdin = { end: (text: string) => (record.stdin += text) };
      const done = new Promise((resolve, reject) =>
        setTimeout(() =>
          code === 0
            ? resolve({ stdout: lines.join("\n"), stderr: "" })
            : reject(Object.assign(new Error("plxd dial failed"), { code, stderr: "" })),
        ),
      );
      return Object.assign(done, { child: { stdin } });
    },
  });
  return { ...(await actual<typeof import("node:child_process")>()), spawn, execFile };
});
/** This computer's own IPv4 address, or none while it has no network. */
const own = vi.hoisted(() => ({ address: "192.168.1.5" }));
vi.mock("node:os", async (actual) => ({
  ...(await actual<typeof import("node:os")>()),
  networkInterfaces: () => ({
    lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    en0: own.address ? [{ family: "IPv4", address: own.address, internal: false }] : undefined,
  }),
}));

/** A Clerk token as the account hands it out: a JWT for user `user_1`, unsigned here. */
const clerkToken = (use: string) =>
  [{ alg: "RS256" }, { sub: "user_1", use }, "sig"]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
const relayToken = clerkToken("relay");
const freshToken = clerkToken("fresh");
/** `token`'s SHA-256, as `relay/sign` takes it. */
const hashOf = (token: string) => createHash("sha256").update(token).digest("base64url");

/** A fake signed-in account, whose sign-ins the test calls. */
function signedIn() {
  const listeners: (() => void)[] = [];
  const finishes: (() => void)[] = [];
  const signOuts: (() => void)[] = [];
  return {
    account: {
      accessToken: async (): Promise<string | undefined> => relayToken,
      currentToken: (): string | undefined => relayToken,
      freshToken: async () => freshToken,
      onSignIn: (listener: () => void) => void listeners.push(listener),
      signedOut: () => false,
      onSignOut: (listener: () => void) => void signOuts.push(listener),
      clerkUnreachable: () => fake.clerkDown,
      // Proofs (0116): none on an instance without the device client, as every test starts.
      onFinish: (listener: () => void) => void finishes.push(listener),
      readKeys: (_read: () => Promise<unknown>) => {},
      proof: (_hostId?: string): AccountProof | undefined => undefined,
      computerProof: (): AccountProof | undefined => undefined,
      canFinish: (_hostId?: string) => false,
      move: {
        pending: (): { hosts?: string[]; signedIn: boolean } | undefined => undefined,
        developmentToken: async (): Promise<string | undefined> => undefined,
        listed: (_hosts: string[]) => {},
      },
    },
    signIn: () => listeners.forEach((listener) => listener()),
    signOut: () => signOuts.forEach((listener) => listener()),
    /** The browser's second step ended, with a proof or refused. */
    finish: () => finishes.forEach((listener) => listener()),
  };
}

/**
 * A signed-in account whose token isn't there yet. As in account.ts, asking for the current token
 * starts a refresh, and every call joins the one running. The test ends it, with a token or without.
 */
function withoutToken() {
  let held: string | undefined;
  let refreshing: Promise<string | undefined> | undefined;
  let end = (_token?: string) => {};
  const accessToken = () =>
    (refreshing ??= new Promise<string | undefined>((resolve) => (end = resolve)).finally(
      () => (refreshing = undefined),
    ));
  return {
    account: {
      ...signedIn().account,
      accessToken,
      currentToken: () => {
        if (!held) void accessToken();
        return held;
      },
    },
    /** Ends the refresh with `token`, which later calls get too, unless it's `stale` already. */
    refreshed: async (token?: string, stale = false) => {
      if (!stale) held = token;
      end(token);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

const studio = "alfEbFC1hWlmHpbBo55sMKZ0PQ_RqGqTzdoMYJy-m6o";
const buildBox = "Q2s9vX1k7d0b8Lr4mT6pWc3eYh5uNz2aFgJ_iK-oPqR";
const newBox = "Z9y8Xw7V6u5T4s3R2q1P0o9N8m7L6k5J4i3H2g1F0eD";
const connected = (capabilities = {}): ConnectionState => ({
  status: "connected",
  plxd: "1.0.0",
  protocol: 1,
  capabilities,
});
const refused: ConnectionState = {
  status: "failed",
  error: { reason: "refused", message: "studio hasn't let this computer in yet." },
  retrying: false,
};
/** What a request that waited gets when its connection drops, and one the relay can't be reached for. */
const lost = {
  error: { code: -32000, message: "unreachable", data: { kind: "relayUnreachable" } },
};
/** `percent` of a daily limit of 100 bytes. */
const used = (percent: number) => ({ bytes: percent, limit: 100, resetsAt: 0 });
/** `access/get` as plxd answers it at once, vouching for `approvedHosts`; a wait never answers. */
const accessState = (approvedHosts: string[]) => (params: { after?: number }) =>
  params.after === undefined
    ? {
        result: { version: 1, approvedClients: [], removedClients: [], approvedHosts },
      }
    : new Promise(() => {});

/** Starts hosts.ts afresh with `settings`, and answers its local connection. */
async function start(settings: object, account?: ReturnType<typeof signedIn>["account"]) {
  vi.resetModules();
  fake.made.length = 0;
  fake.dials.length = 0;
  fake.opened.length = 0;
  fake.handlers.clear();
  fake.appEvents.clear();
  fake.sent.clear();
  fake.userData = mkdtempSync(path.join(tmpdir(), "plx1163-"));
  writeFileSync(
    path.join(fake.userData, "settings.json"),
    JSON.stringify({ hosts: [], ...settings }),
  );
  const { startHosts } = await import("./hosts");
  startHosts(account as never, () => "1.0.0");
  return fake.made[0]!;
}

/** Account computer `relayId`'s latest connection. */
const accountConnection = (relayId: string) =>
  fake.made.findLast((c) => c.options.command()?.includes(`--account=${relayId}`));

/** What the renderer last heard of account computer `relayId`. */
const listed = (relayId: string) =>
  (fake.sent.get("parallax:devices") as DeviceHost[] | undefined)?.find(
    (d) => d.id === `account:${relayId}`,
  );

test("discovery follows connect, keeps devices through a failed read, and revives a stopped one", async () => {
  vi.useFakeTimers();
  fake.userData = mkdtempSync(path.join(tmpdir(), "plx823-"));
  try {
    const device = { id: "n1", hostName: "thinkpad", ip: "100.64.0.2", os: "linux" };
    writeFileSync(
      path.join(fake.userData, "settings.json"),
      JSON.stringify({ hosts: [], devices: [device] }),
    );
    const { startHosts } = await import("./hosts");
    startHosts(undefined, () => "1.0.0");
    const [local] = fake.made;
    const devices = () => fake.made.filter((each) => each.options.device === "thinkpad");
    const settings = (connect: boolean) =>
      fake.answers.set("host/settings/get", { result: { connect } });
    fake.answers.set("connect/devices", { result: { devices: [] } });

    settings(false);
    local!.set({ status: "connected", plxd: "1.0.0", protocol: 1, capabilities: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.connect.at(-1)).toMatchObject({ on: false });
    expect(devices()).toHaveLength(0);

    // `plxd connect on`, run outside the app, is followed at the next discovery.
    settings(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fake.connect.at(-1)).toMatchObject({ on: true });
    expect(devices()).toHaveLength(1);
    const [thinkpad] = devices();

    // One that stopped retrying, as after an incompatible protocol, tries again. Until then, it's
    // left alone.
    expect(thinkpad!.retry).not.toHaveBeenCalled();
    thinkpad!.state = {
      status: "failed",
      error: { reason: "incompatibleProtocol", message: "old" },
      retrying: false,
    };
    await vi.advanceTimersByTimeAsync(15_000);
    expect(thinkpad!.retry).toHaveBeenCalled();

    // A failed or timed-out read keeps the devices.
    fake.answers.delete("host/settings/get");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(thinkpad!.disposed).toBe(false);
    expect(fake.connect.at(-1)).toMatchObject({ on: true });

    // A definite off drops them.
    settings(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(thinkpad!.disposed).toBe(true);
    expect(fake.connect.at(-1)).toMatchObject({ on: false });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("streamFile answers ranges in agent/file slices, and refuses what isn't a file plxd serves", async () => {
  vi.useFakeTimers();
  fake.userData = mkdtempSync(path.join(tmpdir(), "plx836-"));
  vi.resetModules();
  fake.made.length = 0;
  try {
    const { startHosts, streamFile } = await import("./hosts");
    startHosts(undefined, () => "1.0.0");
    const [local] = fake.made;
    const capabilities = { fileChunks: { chunkBytes: 4, maxBytes: 1024 } };
    local!.set({ status: "connected", plxd: "1.0.0", protocol: 1, capabilities });
    // A 20-byte file, read 4 bytes a slice.
    const file = Buffer.from("0123456789abcdefghij");
    const reads: unknown[] = [];
    fake.answers.set("agent/file", (params: { offset?: number; length?: number }) => {
      reads.push(params);
      const { offset = 0, length = 4 } = params;
      const content = file.subarray(offset, offset + length).toString("base64");
      return {
        result: { path: "", side: "working", exists: true, size: 20, content, tooLarge: false },
      };
    });
    const url = "plx-file://file/local/run-1/clips%2Fdemo.mp4";
    const read = async (range: string | null) => {
      reads.length = 0;
      const response = await streamFile(url, range);
      return { response, text: await response.text(), reads: reads.slice() };
    };
    const slices = (...offsets: number[]) =>
      offsets.map((offset) => ({
        runId: "run-1",
        path: "clips/demo.mp4",
        side: "working",
        offset,
        length: 4,
      }));

    const some = await read("bytes=2-5");
    expect(some.response.status).toBe(206);
    const { "content-security-policy": policy, ...headers } = Object.fromEntries(
      some.response.headers,
    );
    expect(headers).toEqual({
      "accept-ranges": "bytes",
      "content-length": "4",
      "content-range": "bytes 2-5/20",
      "content-type": "video/mp4",
    });
    expect(policy).toMatch(/^sandbox allow-scripts allow-forms;/);
    expect(some.text).toBe("2345");
    expect(some.reads).toEqual(slices(2));

    const open = await read("bytes=3-");
    expect(open.response.headers.get("content-range")).toBe("bytes 3-19/20");
    expect(open.text).toBe("3456789abcdefghij");
    expect(open.reads).toEqual([...slices(3, 7, 11, 15), { ...slices(19)[0], length: 1 }]);

    const tail = await read("bytes=-5");
    expect(tail.response.headers.get("content-range")).toBe("bytes 15-19/20");
    expect(tail.text).toBe("fghij");
    expect(tail.reads[0]).toEqual({
      runId: "run-1",
      path: "clips/demo.mp4",
      side: "working",
      sizeOnly: true,
    });

    const whole = await read(null);
    expect(whole.response.status).toBe(200);
    expect(whole.response.headers.get("content-length")).toBe("20");
    expect(whole.response.headers.has("content-range")).toBe(false);
    expect(whole.text).toBe(file.toString());
    expect(whole.reads).toEqual(slices(0, 4, 8, 12, 16));

    // An HTML file is a page, which the side panel frames (PLX-1484), sandboxed by its policy.
    const page = await streamFile("plx-file://file/local/run-1/report.html", null);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("content-security-policy")).toBe(policy);

    const past = await read("bytes=25-");
    expect(past.response.status).toBe(416);
    expect(past.response.headers.get("content-range")).toBe("bytes */20");
    expect((await read("bytes=0-1,4-5")).response.status).toBe(416);

    // A malformed address, a host that isn't this app's or can't read slices, and plxd's refusals.
    const status = async (address: string) => (await streamFile(address, "bytes=0-")).status;
    for (const address of [
      "plx-file://file/local/run-1",
      "plx-file://file/local/run-1/clips/demo.mp4",
      "plx-file://file/local/run-1/%zz",
    ])
      expect(await status(address)).toBe(400);
    expect(await status("plx-file://file/elsewhere/run-1/demo.mp4")).toBe(404);
    fake.answers.set("agent/file", { error: { code: -32602, message: "path is under .git" } });
    expect(await status("plx-file://file/local/run-1/.git%2Fconfig")).toBe(403);
    fake.answers.set("agent/file", { error: { code: -32000, message: "unknown run" } });
    expect(await status("plx-file://file/local/run-2/demo.mp4")).toBe(404);
    fake.answers.set("agent/file", {
      result: { path: "", side: "working", exists: false, tooLarge: false },
    });
    expect(await status(url)).toBe(404);
    local!.set({ status: "connected", plxd: "1.0.0", protocol: 1, capabilities: {} });
    expect(await status(url)).toBe(404);
  } finally {
    fake.answers.delete("agent/file");
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("the account's computers are asked for on sign-in, focus, the network, Settings opening, and a timer only while a window shows and someone is here", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { account, signIn } = signedIn();
    let asked = 0;
    let hosts = [
      { hostId: studio, name: "studio", online: true, thisComputer: false },
      { hostId: buildBox, name: "macbook", online: true, thisComputer: true },
    ];
    let removed: string[] = [];
    fake.answers.set("relay/hosts", () => (asked++, { result: { hosts, removed } }));
    const local = await start({}, account);
    // The local plxd connecting asks once.
    local.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(1);
    const connection = accountConnection(studio)!;
    expect(connection.options.command()).toEqual([
      process.execPath,
      "dial",
      `--account=${studio}`,
      "--",
      `relay:${studio}`,
    ]);
    expect(connection.options.env?.()).toEqual({ PLXD_RELAY_TOKEN: relayToken });
    expect(accountConnection(buildBox)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(asked).toBe(1);

    // A window on screen reads the list by itself, and discovery runs only when it changed, so a
    // new computer's prompt appears unasked and nothing dials on every read.
    fake.visible = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(asked).toBe(2);
    const dials = fake.dials.length;
    const retries = connection.retry.mock.calls.length;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(asked).toBe(5);
    expect(fake.dials.length).toBe(dials);
    expect(connection.retry.mock.calls.length).toBe(retries);
    hosts = [...hosts, { hostId: newBox, name: "new-box", online: true, thisComputer: false }];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(listed(newBox)?.name).toBe("new-box");
    hosts = hosts.slice(0, 2);
    await vi.advanceTimersByTimeAsync(15_000);

    // Nobody is here behind a locked screen or after 15 minutes without a touch, so the timer stops
    // asking until someone comes back.
    const looksInAnHour = async (idle: typeof fake.idle) => {
      fake.idle = idle;
      asked = 0;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      return asked;
    };
    expect(await looksInAnHour(15 * 60 - 1)).toBe(240);
    expect(await looksInAnHour("unknown")).toBe(240);
    expect(await looksInAnHour(15 * 60)).toBe(0);
    expect(await looksInAnHour("locked")).toBe(0);
    fake.idle = 0;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(asked).toBe(1);

    // The rest ask at once, whether or not a window shows or anyone is here.
    fake.visible = false;
    fake.idle = "locked";

    const triggers = [
      () => fake.appEvents.get("browser-window-focus")!(),
      () => fake.handlers.get("parallax:network")!(),
      () => fake.handlers.get("parallax:discoverAccount")!(),
      signIn,
    ];
    for (const trigger of triggers) {
      trigger();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(asked).toBe(5);

    // A connection that stopped retrying starts again at the next one.
    connection.state = {
      status: "failed",
      error: { reason: "incompatibleProtocol", message: "old" },
      retrying: false,
    };
    fake.appEvents.get("browser-window-focus")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.retry).toHaveBeenCalled();

    // One the account no longer lists stays, and one the relay marks removed is dropped.
    hosts = hosts.slice(1);
    await fake.handlers.get("parallax:discoverAccount")!();
    expect(listed(studio)).toBeDefined();
    removed = [studio];
    fake.handlers.get("parallax:discoverAccount")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.disposed).toBe(true);
    expect(listed(studio)).toBeUndefined();
  } finally {
    fake.idle = 0;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/**
 * An app whose window shows, on a plxd that says when the account's list changes (PLX-2016), with
 * studio connected. `change` edits the list and says so, and `asked` counts the reads.
 */
async function followed() {
  const relay = {
    asked: 0,
    version: 7 as number | undefined,
    hosts: [
      { hostId: studio, name: "studio", online: true, thisComputer: false },
      { hostId: buildBox, name: "macbook", online: true, thisComputer: true },
    ] as RelayHost[],
    /** Ends each `relay/hostsChanged` that waits. */
    waits: [] as ((answer: unknown) => void)[],
    answer: undefined as unknown,
    change(answer: unknown = { result: {} }) {
      if (relay.version !== undefined) relay.version++;
      for (const end of relay.waits.splice(0)) end(answer);
      return vi.advanceTimersByTimeAsync(0);
    },
  };
  fake.answers.clear();
  fake.answers.set("relay/hosts", () => {
    relay.asked++;
    const { hosts, version } = relay;
    return (
      relay.answer ?? { result: { hosts, removed: [], ...(version !== undefined && { version }) } }
    );
  });
  fake.answers.set("relay/hostsChanged", ({ after }: { after: number }) =>
    after === relay.version ? new Promise((resolve) => relay.waits.push(resolve)) : { result: {} },
  );
  const { account } = signedIn();
  const local = await start({}, account);
  fake.visible = true;
  local.set(connected());
  await vi.advanceTimersByTimeAsync(0);
  accountConnection(studio)!.set(connected());
  relay.asked = 0;
  /** The reads in the next `minutes`. */
  const reads = async (minutes: number) => {
    const before = relay.asked;
    await vi.advanceTimersByTimeAsync(minutes * 60_000);
    return relay.asked - before;
  };
  return { relay, account, reads };
}

test("the account's list is read every 5 minutes while plxd says when it changes, and at once when it does (PLX-2016)", async () => {
  vi.useFakeTimers();
  try {
    const { relay, reads } = await followed();
    expect(await reads(4)).toBe(0);
    expect(await reads(60)).toBe(12);
    expect(relay.waits).toHaveLength(1);

    relay.hosts.push({ hostId: newBox, name: "new-box", online: false, thisComputer: false });
    await relay.change();
    expect(listed(newBox)).toMatchObject({ name: "new-box", offline: true });
    relay.hosts[2]!.online = true;
    await relay.change();
    expect(listed(newBox)?.offline).toBeUndefined();
    accountConnection(newBox)!.set(connected());

    // A computer that comes and goes every 5 seconds costs no more than with the timer alone, but
    // for the 3 looks that were saved.
    const flapping = async () => {
      const before = relay.asked;
      for (let i = 0; i < 120; i++) {
        relay.hosts[2]!.online = !relay.hosts[2]!.online;
        await relay.change();
        await vi.advanceTimersByTimeAsync(5_000);
      }
      return relay.asked - before;
    };
    const told = await flapping();
    const { version } = relay;
    relay.version = undefined;
    expect(told).toBeLessThanOrEqual((await flapping()) + 3);
    relay.version = version;

    // With no window on screen, word of a change waits for the next look once one is.
    await reads(1);
    fake.visible = false;
    const seen = relay.asked;
    relay.hosts.pop();
    await relay.change();
    await reads(60);
    expect(relay.asked).toBe(seen);
    fake.visible = true;
    expect(await reads(0.25)).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test.each([
  ["plxd, or the relay, is older", (f) => ((f.relay.version = undefined), f.relay.change())],
  ["its plxd lost the wait", (f) => ((f.relay.version = undefined), f.relay.change(lost))],
  ["a computer listed as online doesn't answer", () => accountConnection(studio)!.set(refused)],
  [
    "a computer nears its daily limit",
    (f) => ((f.relay.hosts[1]!.usage = used(80)), f.relay.change()),
  ],
  ["the last read failed", (f) => ((f.relay.answer = lost), f.relay.change())],
  [
    "computers wait to move to production",
    (f) => {
      f.account.move.pending = () => ({ hosts: [studio], signedIn: true });
      f.account.move.developmentToken = async () => relayToken;
      return fake.handlers.get("parallax:discoverAccount")!();
    },
  ],
] satisfies [string, (f: Awaited<ReturnType<typeof followed>>) => unknown][])(
  "the account's list is still read every 15 seconds when %s (PLX-2016)",
  async (_why, happens) => {
    vi.useFakeTimers();
    try {
      const all = await followed();
      expect(await all.reads(1)).toBe(0);
      await happens(all);
      expect(await all.reads(1)).toBeGreaterThanOrEqual(4);
    } finally {
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test.each(["relay", "clerk"])(
  "an outage (%s) still takes two of the timer's looks to show when a change brings a look before them, and a blip shows nothing (PLX-2016)",
  async (what) => {
    vi.useFakeTimers();
    try {
      const { relay, account, reads } = await followed();
      const notice = () => fake.sent.get("parallax:connectNotice");
      const down = (is: boolean) => {
        if (what === "relay") relay.answer = is ? lost : undefined;
        else {
          fake.clerkDown = is;
          account.accessToken = async () => (is ? undefined : relayToken);
        }
      };
      await reads(1);
      // Down 1 second before the timer's look, for less than 15 seconds.
      await vi.advanceTimersByTimeAsync(14_000);
      down(true);
      await relay.change();
      await vi.advanceTimersByTimeAsync(1_000);
      down(false);
      await reads(1);
      expect(notice()).toBeUndefined();

      // The same, for longer.
      await vi.advanceTimersByTimeAsync(14_000);
      down(true);
      await relay.change();
      await vi.advanceTimersByTimeAsync(15_999);
      expect(notice()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(notice()).toBe(what);
      down(false);
      await reads(0.25);
      expect(notice()).toBeNull();
    } finally {
      fake.clerkDown = false;
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test("a pause shows at once, and the app's own looks wait minutes, while Try again asks at once (PLX-2017)", async () => {
  vi.useFakeTimers();
  try {
    const { relay, reads } = await followed();
    const notice = () => fake.sent.get("parallax:connectNotice");
    const box = accountConnection(studio)!;
    relay.answer = {
      error: {
        code: -32000,
        message: "Parallax Connect is paused.",
        data: { kind: "relayUnreachable", detail: { paused: true } },
      },
    };
    await relay.change();
    expect(relay.asked).toBe(1);
    expect(notice()).toBe("paused");
    // Nor do a focus, a network change, or what Settings and Add a computer read on a timer.
    const nudge = async () => {
      fake.appEvents.get("browser-window-focus")!();
      await fake.handlers.get("parallax:network")!({}, "change");
      await fake.handlers.get("parallax:discoverAccount")!();
      return fake.handlers.get("parallax:relayHosts")!();
    };
    expect(await nudge()).toBe("Parallax Connect is paused");
    expect(await reads(4.9)).toBe(0);
    // The open connection is left alone.
    expect([box.disposed, box.reconnect.mock.calls.length]).toEqual([false, 0]);

    const tryAgain = async () => {
      await fake.handlers.get("parallax:retry")!({}, "local");
      await fake.handlers.get("parallax:discoverAccount")!();
    };
    const { asked } = relay;
    await tryAgain();
    expect(relay.asked).toBe(asked + 1);
    expect(notice()).toBe("paused");
    await nudge();
    expect(await reads(4.9)).toBe(0);

    // It's back. Within 10 minutes the app finds out, and dials the computers that wait.
    box.set({ status: "connecting" });
    relay.answer = undefined;
    await reads(5.5);
    expect(notice()).toBeNull();
    expect(box.reconnect).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a pause's notice ends once a computer is reached through Parallax Connect, and a wake or the network coming back asks again (PLX-2017)", async () => {
  vi.useFakeTimers();
  // The shortest wait, 5 minutes. A random one can end between two of the steps below.
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    const { relay, reads } = await followed();
    relay.hosts.push({ hostId: newBox, name: "new-box", online: true, thisComputer: false });
    await relay.change();
    const notice = () => fake.sent.get("parallax:connectNotice");
    const [near, far] = [accountConnection(studio)!, accountConnection(newBox)!];
    const pause = async () => {
      relay.answer = {
        error: {
          code: -32000,
          message: "Parallax Connect is paused.",
          data: { kind: "relayUnreachable", detail: { paused: true } },
        },
      };
      await relay.change();
      await reads(5.1);
      expect(notice()).toBe("paused");
    };
    await pause();

    // Try again on one computer's card reaches it, and the other is dialed now too.
    relay.answer = undefined;
    far.set({ status: "connecting" });
    await fake.handlers.get("parallax:retry")!({}, `account:${studio}`);
    near.options.onRoute!("192.168.1.20:7341");
    expect(notice()).toBe("paused");
    expect(far.reconnect).not.toHaveBeenCalled();
    near.options.onRoute!(`relay:${studio}`);
    expect(notice()).toBeNull();
    expect(far.reconnect).toHaveBeenCalledTimes(1);

    for (const event of ["resume", "online"]) {
      await pause();
      const { asked } = relay;
      await fake.handlers.get("parallax:discoverAccount")!();
      expect(relay.asked, event).toBe(asked);
      if (event === "resume") fake.appEvents.get("resume")!();
      else await fake.handlers.get("parallax:network")!({}, "online");
      await fake.handlers.get("parallax:discoverAccount")!();
      expect(relay.asked, event).toBeGreaterThan(asked);
      // Still paused, so it's left alone again.
      expect(await reads(4.9), event).toBe(0);
    }
  } finally {
    random.mockRestore();
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a change is looked at at once while looks are saved, and each of the timer's looks that rests saves one, up to 3 (PLX-2016)", async () => {
  vi.useFakeTimers();
  try {
    const { relay, reads } = await followed();
    /** How many of the next 5 changes are looked at at once. */
    const atOnce = async () => {
      const { asked } = relay;
      for (let i = 0; i < 5; i++) await relay.change();
      return relay.asked - asked;
    };
    expect(await atOnce()).toBe(3);
    // The next look sees the changes that weren't, and the two after it rest.
    expect(await reads(0.75)).toBe(1);
    expect(await atOnce()).toBe(2);
    expect(await reads(4)).toBe(1);
    expect(await atOnce()).toBe(3);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("the account's list rests with a computer that's offline or turned off here, and Clerk going down still shows (PLX-2016)", async () => {
  vi.useFakeTimers();
  try {
    const { relay, account, reads } = await followed();
    await reads(1);
    accountConnection(studio)!.set(refused);
    fake.handlers.get("parallax:setDeviceEnabled")!({}, `account:${studio}`, false);
    relay.hosts.push({ hostId: newBox, name: "new-box", online: false, thisComputer: false });
    await relay.change();
    expect(await reads(4)).toBe(0);

    account.accessToken = async () => undefined;
    fake.clerkDown = true;
    await reads(0.5);
    expect(fake.sent.get("parallax:connectNotice")).toBe("clerk");
    account.accessToken = async () => relayToken;
    fake.clerkDown = false;
    await reads(0.25);
    expect(fake.sent.get("parallax:connectNotice")).toBeNull();
  } finally {
    fake.clerkDown = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an account computer says the faster way its session goes, until that connection ends", async () => {
  await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] });
  const connection = accountConnection(studio)!;
  connection.options.onRoute!(`relay:${studio}`);
  connection.set(connected());
  connection.options.onCarried!("udp");
  expect(listed(studio)).toMatchObject({ route: `relay:${studio}`, carried: "udp" });
  connection.options.onCarried!(undefined);
  expect(listed(studio)?.carried).toBeUndefined();
  connection.options.onCarried!("direct");
  connection.set({ status: "connecting" });
  connection.options.onRoute!(`relay:${studio}`);
  expect(listed(studio)).toMatchObject({ route: `relay:${studio}`, carried: undefined });
});

test("an account computer on the relay moves once a re-check finds a direct route", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    await start({ accounts: [{ hostId: studio, name: "studio", routes: ["192.168.1.20:7341"] }] });
    const connection = accountConnection(studio)!;
    expect(connection.options.command()?.slice(-2)).toEqual([
      "192.168.1.20:7341",
      `relay:${studio}`,
    ]);
    connection.options.onRoute!(`relay:${studio}`);
    connection.set(connected());

    fake.dialOutput = { lines: ['{"route":"192.168.1.20:7341"}'], code: 0 };
    fake.handlers.get("parallax:network")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.dials.at(-1)?.args).toEqual([
      "dial",
      "--probe",
      `--account=${studio}`,
      "--",
      "192.168.1.20:7341",
    ]);
    expect(connection.reconnect).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an account computer dialed with no token is dialed again, once, when one arrives, and never without one (PLX-1849)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { account, refreshed } = withoutToken();
    await start({ accounts: [{ hostId: studio, name: "studio", routes: ["10.0.0.5"] }] }, account);
    const connection = accountConnection(studio)!;
    const dialed: unknown[] = [];
    const dial = () => void dialed.push(connection.options.env?.());
    connection.reconnect.mockImplementation(dial);

    // Signed out, or Clerk not answering, brings no token. One too old to use would leave the new
    // dial waiting for another. Neither dials again.
    dial();
    await refreshed();
    dial();
    await refreshed(relayToken, true);
    expect(dialed).toEqual([undefined, undefined]);

    // Two dials go out before it arrives, and the last one failed and waits to try again.
    dial();
    dial();
    connection.set({
      status: "failed",
      error: { reason: "exited", message: "Couldn't reach studio." },
      retrying: true,
    });
    await refreshed(relayToken);
    expect(dialed.slice(2)).toEqual([undefined, undefined, { PLXD_RELAY_TOKEN: relayToken }]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test.each<
  [
    string,
    (connection: InstanceType<typeof fake.FakeConnection>) => unknown,
    { signedIn: boolean }?,
  ]
>([
  ["is connected", (connection) => connection.set(connected())],
  ["named its route", (connection) => connection.options.onRoute!("10.0.0.5")],
  ["refused this app", (connection) => connection.set(refused)],
  [
    "is being signed in to",
    () => {
      fake.dialOutput = { lines: [], code: 4 };
      return fake.handlers.get("parallax:enterSetupCode")!({}, `account:${studio}`, "123456");
    },
  ],
  [
    "was turned off",
    () => fake.handlers.get("parallax:setDeviceEnabled")!({}, `account:${studio}`, false),
  ],
  // That session's refreshes aren't shared, so waiting for one would start another.
  ["may be on a development session", () => {}, { signedIn: false }],
])(
  "a token that arrives late dials no computer again that %s (PLX-1849)",
  async (_name, since, development) => {
    vi.useFakeTimers();
    fake.answers.clear();
    try {
      const { account, refreshed } = withoutToken();
      account.move.pending = () => development;
      await start(
        { accounts: [{ hostId: studio, name: "studio", routes: ["10.0.0.5"] }] },
        account,
      );
      const connection = accountConnection(studio)!;
      connection.options.env?.();
      void since(connection);
      await refreshed(relayToken);
      expect(connection.options.env?.()).toEqual({ PLXD_RELAY_TOKEN: relayToken });
      expect(connection.reconnect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test("a new computer takes its code, one run each and 5 an hour; a vouched one signs in and shows its code while it waits", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const merged: unknown[] = [];
    fake.answers.set("access/get", accessState([studio]));
    fake.answers.set("access/merge", (params: unknown) => (merged.push(params), { result: {} }));
    const local = await start(
      {
        localName: "macbook",
        accounts: [
          { hostId: studio, name: "studio", routes: ["192.168.1.20:7341"] },
          { hostId: buildBox, name: "build-box", routes: [] },
        ],
      },
      signedIn().account,
    );
    local.set(connected({ accountAccess: {} }));
    const box = accountConnection(buildBox)!;
    // It answers with its key, so the dialog asks for its code.
    fake.dialOutput = { lines: [`{"route":"relay:${buildBox}"}`], code: 0 };
    box.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    // It shows no code to compare here, so typing is what's left.
    expect(fake.dials.map((d) => d.args[1])).toEqual(["--probe", `--account=${buildBox}`]);
    expect(fake.dials[1]?.args).toContain("--compare");
    expect(listed(buildBox)?.access).toEqual({ step: "needsCode" });

    const enter = (code: string) =>
      fake.handlers.get("parallax:enterSetupCode")!({}, `account:${buildBox}`, code) as Promise<
        string | undefined
      >;
    expect(await enter("12 34")).toBe("Enter the 6 digits it shows.");
    expect(fake.dials).toHaveLength(2);

    fake.dialOutput = { lines: [], code: 5 };
    const wrong = enter("482 913");
    await vi.advanceTimersByTimeAsync(0);
    expect(await wrong).toMatch(/wrong, used, or expired/);
    expect(fake.dials.at(-1)).toEqual({
      args: [
        "dial",
        `--account=${buildBox}`,
        "--pair",
        "--name=macbook",
        "--",
        `relay:${buildBox}`,
      ],
      stdin: "482913\n",
    });
    expect(listed(buildBox)?.access).toMatchObject({
      step: "needsCode",
      error: expect.any(String),
    });

    const paired = {
      fingerprint: "f",
      name: "build-box",
      routes: ["10.0.0.5:7341", `relay:${buildBox}`],
    };
    fake.dialOutput = { lines: [JSON.stringify(paired)], code: 0 };
    const right = enter("123456");
    await vi.advanceTimersByTimeAsync(0);
    expect(await right).toBeUndefined();
    expect(merged).toContainEqual({
      approvedClients: [],
      removedClients: [],
      approvedHosts: [buildBox],
    });
    expect(box.retry).toHaveBeenCalled();
    expect(listed(buildBox)?.access).toBeUndefined();
    expect(box.options.command()?.slice(-2)).toEqual(["10.0.0.5:7341", `relay:${buildBox}`]);

    // Two runs so far; three more, then none this hour, without running plxd.
    fake.dialOutput = { lines: [], code: 5 };
    for (let i = 0; i < 3; i++) {
      const tried = enter("000000");
      await vi.advanceTimersByTimeAsync(0);
      await tried;
    }
    const dials = fake.dials.length;
    expect(await enter("000000")).toMatch(/5 tries/);
    expect(fake.dials).toHaveLength(dials);

    // The local plxd vouches for studio, so it signs in with a fresh token.
    fake.dialOutput = {
      lines: [
        '{"status":"pending","request":"r1","code":"731905"}',
        `{"status":"approved","name":"studio","routes":["192.168.1.30:7341","relay:${studio}"]}`,
      ],
      code: 0,
    };
    const connection = accountConnection(studio)!;
    const attempt = { id: "0123456789abcdef", stage: "access", reason: "notApproved" } as const;
    connection.set({ ...refused, error: { ...refused.error, attempt } });
    await vi.advanceTimersByTimeAsync(5);
    expect(fake.dials.at(-1)).toEqual({
      // It goes on with the try that was refused (PLX-1996).
      trace: attempt.id,
      args: [
        "dial",
        `--account=${studio}`,
        "--sign-in",
        "--name=macbook",
        "--",
        "192.168.1.20:7341",
        `relay:${studio}`,
      ],
      stdin: `${freshToken}\n`,
    });
    expect(listed(studio)?.access).toEqual({ step: "pending", code: "731905" });
    await vi.advanceTimersByTimeAsync(20);
    expect(listed(studio)?.access).toBeUndefined();
    expect(connection.retry).toHaveBeenCalled();
    expect(connection.options.command()?.slice(-2)).toEqual([
      "192.168.1.30:7341",
      `relay:${studio}`,
    ]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a window's subscription reaches plxd with its project, which shell needs", async () => {
  fake.answers.clear();
  const local = await start({});
  try {
    const params = { after: 7, logId: "log-1", project: "o-1", shell: true };
    fake.handlers.get("parallax:subscribe")!({ sender: {} }, "local", "key-1", params);
    expect(local.subscribe.mock.calls[0]?.[0]).toEqual(params);
  } finally {
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("Fix now says so when there's no bundled plxd to move to its service", async () => {
  fake.answers.clear();
  await start({});
  try {
    // A development build has none, so one run ends with nothing serving, and it says that.
    expect(await fake.handlers.get("parallax:startServiceNow")!()).toBe(
      "Parallax couldn't start its service.",
    );
  } finally {
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a relay id that starts with a hyphen reaches plxd as a value, not a flag", async () => {
  fake.answers.clear();
  const hyphen = "-Kz8DTElabcdefghijklmnopqrstuvwxyz012345678";
  try {
    await start({ accounts: [{ hostId: hyphen, name: "box", routes: [] }] });
    expect(accountConnection(hyphen)!.options.command()).toContain(`--account=${hyphen}`);
  } finally {
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an account computer's agent install and CLI sign-in run in its own plxd's terminals, with no ssh", async () => {
  fake.answers.clear();
  try {
    await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] });
    const connection = accountConnection(studio)!;
    connection.set(connected());
    fake.answers.set("host/version", {
      result: { plxd: "1.0.0", protocol: { min: 1, max: 1 }, os: "linux", arch: "x86_64" },
    });
    fake.answers.set("accounts/list", {
      result: { clis: [{ cli: "claude", path: "/home/me/.local/bin/claude" }] },
    });
    const open = (target: object) =>
      fake.handlers.get("parallax:openTerminal")!(
        { sender: {} },
        "t1",
        { hostId: `account:${studio}`, ...target },
        80,
        24,
      );

    expect(await open({ install: "claude" })).toBeUndefined();
    expect(await open({ cli: "claude" })).toBeUndefined();
    type Opened = { runner: unknown; params: { command: { program: string; args: string[] } } };
    const [install, signIn] = fake.opened as Opened[];
    expect(install!.runner).toBe(connection);
    expect(install!.params.command.program).toBe("/bin/sh");
    expect(install!.params.command.args[0]).toBe("-lc");
    expect(signIn!.runner).toBe(connection);
    expect(signIn!.params.command).toMatchObject({ program: "/home/me/.local/bin/claude" });
    for (const each of fake.opened) expect(JSON.stringify(each.params)).not.toMatch(/\bssh\b/);
    expect(
      await fake.handlers.get("parallax:install")!({}, `account:${studio}`, "opencode"),
    ).toMatch(/install in a terminal there/);
  } finally {
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/** Lists a connection answers `access/get` with, by connection; a wait never answers. */
function listsBy(of: (connection: unknown) => object | undefined) {
  return (params: { after?: number }, connection: unknown) =>
    params.after !== undefined
      ? new Promise(() => {})
      : {
          result: {
            version: 1,
            approvedClients: [],
            removedClients: [],
            approvedHosts: [],
            ...of(connection),
          },
        };
}

test("a connecting computer and this one copy approved and removed keys and host ids both ways", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const local = await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] });
    const connection = accountConnection(studio)!;
    fake.answers.set(
      "access/get",
      listsBy((c) =>
        c === local
          ? { approvedClients: ["k1", "k2"], approvedHosts: [studio] }
          : { approvedClients: ["k3"], removedClients: ["k2"], approvedHosts: [buildBox] },
      ),
    );
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === local ? "self" : studio },
    }));
    const merged = new Map<unknown, unknown>();
    fake.answers.set("access/merge", (params: unknown, c: unknown) => {
      merged.set(c, params);
      return { result: {} };
    });
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    expect(merged.size).toBe(0);

    connection.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    const union = {
      approvedClients: ["k1", "k3"],
      removedClients: ["k2"],
      approvedHosts: [buildBox, "self", studio].sort(),
    };
    expect(merged.get(local)).toEqual(union);
    expect(merged.get(connection)).toEqual(union);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/**
 * The local plxd, connection `local`, as a store: it keeps merged restrictions and answers with
 * them, and fails while `down`. It approves `studio`. Other connections answer `access/get` with
 * `others`. `merged` is every merge asked for, and a merge wakes the watch on `local`.
 */
function ownPlxd(local: unknown, others: (connection: unknown) => object = () => ({})) {
  const plxd = { down: false, allowedHosts: [] as string[], merged: [] as unknown[] };
  let wake = () => {};
  const none = { version: 1, approvedClients: [], removedClients: [], approvedHosts: [] };
  const lists = () => ({ ...none, approvedHosts: [studio], allowedHosts: plxd.allowedHosts });
  const restarted = { error: { code: -32000, message: "plxd restarted" } };
  fake.answers.set("access/get", (params: { after?: number }, c: unknown) => {
    if (params.after !== undefined)
      return new Promise((resolve) => {
        if (c === local) wake = () => resolve({ result: lists() });
      });
    if (c !== local) return { result: { ...none, ...others(c) } };
    return plxd.down ? restarted : { result: lists() };
  });
  fake.answers.set("access/merge", (params: { allowedHosts?: string[] }, c: unknown) => {
    plxd.merged.push(params);
    if (c !== local) return { result: lists() };
    if (plxd.down) return restarted;
    plxd.allowedHosts = [...new Set([...plxd.allowedHosts, ...(params.allowedHosts ?? [])])];
    wake();
    return { result: lists() };
  });
  return plxd;
}

/** `plxd dial` answers with each of `runs` in turn, staying on the last. */
function dialRuns(
  ...runs: { lines: string[]; afterAllow?: string[]; stderr?: string; code: number }[]
) {
  fake.dialOutput = {
    get lines() {
      return runs[0]!.lines;
    },
    get afterAllow() {
      return runs[0]!.afterAllow;
    },
    get stderr() {
      return runs[0]!.stderr;
    },
    get code() {
      return (runs.length > 1 ? runs.shift()! : runs[0]!).code;
    },
  };
}

const offline: ConnectionState = {
  status: "failed",
  error: { reason: "unresponsive", message: "It's offline." },
  retrying: true,
};
const pendingLine = '{"status":"pending","request":"r1","code":"482913"}';
const approvedLine = '{"status":"approved","name":"build-box","routes":[]}';

/**
 * A signed-in app using `studio` and `buildBox`, whose lists `lists` adds to, and its removals.
 * `own` is what this computer's plxd lists.
 */
async function usingBoth(
  lists: object | ((connection: unknown) => object) = {},
  own: object = { approvedHosts: [studio, buildBox] },
  account = signedIn().account,
) {
  const local = await start(
    {
      localName: "macbook",
      accounts: [
        { hostId: studio, name: "studio", routes: [] },
        { hostId: buildBox, name: "build-box", routes: [] },
      ],
    },
    account,
  );
  const removed: unknown[] = [];
  fake.answers.set("access/remove", (params: unknown, c: unknown) => {
    removed.push([c === local, params]);
    return { result: {} };
  });
  fake.answers.set(
    "access/get",
    listsBy((c) => (c === local ? own : typeof lists === "function" ? lists(c) : lists)),
  );
  return {
    local,
    removed,
    first: accountConnection(studio)!,
    second: accountConnection(buildBox)!,
  };
}

const signInRuns = () => fake.dials.filter((d) => d.args.includes("--sign-in"));

const allowAlone = { approvedHosts: [studio], allowedHosts: [buildBox] };

test("a computer added with Allow alone can't lead this app to start over", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const claim = { removedClients: ["old-key"], readOnlyClients: ["old-key"] };
    const { local, removed, second } = await usingBoth(
      (c) => (c === accountConnection(buildBox) ? claim : {}),
      allowAlone,
    );
    dialRuns(
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      // Its refusal of the sign-in says the same.
      { lines: [], code: 6 },
    );
    local.set(connected({ accountAccess: {} }));
    second.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    second.set(refused);
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns()).toHaveLength(1);
    expect(listed(buildBox)?.access).toMatchObject({
      step: "ask",
      why: expect.stringMatching(/nothing shows it's really yours/) as string,
    });
    expect(fake.sent.get("parallax:keyStanding")).toBeUndefined();

    expect(await fake.handlers.get("parallax:startOver")!()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30);
    expect(removed).toEqual([]);
    expect(fake.dials.map((d) => d.args[1])).not.toContain("--new-device-key");
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("starting over sends a computer added with Allow alone no token, and a second click does nothing", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, removed, first, second } = await usingBoth(
      (c) => (c === accountConnection(studio) ? { readOnlyClients: ["old-key"] } : {}),
      allowAlone,
    );
    dialRuns(
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"new-key"}'], code: 0 },
      // The verified computer's request is denied.
      { lines: [pendingLine], code: 5 },
    );
    local.set(connected({ accountAccess: {} }));
    first.set(connected({ accountAccess: {} }));
    second.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.sent.get("parallax:keyStanding")).toBe("readOnly");

    const started = fake.handlers.get("parallax:startOver")!();
    const again = fake.handlers.get("parallax:startOver")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(await started).toBeUndefined();
    expect(await again).toBeUndefined();
    first.set(refused);
    second.set(refused);
    await vi.advanceTimersByTimeAsync(30);

    expect(removed).toEqual([[true, { thumbprint: "old-key" }]]);
    expect(signInRuns().map((d) => d.args[1])).toEqual([`--account=${studio}`]);
    expect(listed(studio)?.access?.step).toBe("ask");
    expect(listed(buildBox)?.access).toEqual({ step: "needsCode", quiet: true });

    // With no mark left, another click doesn't remove the new key.
    expect(await fake.handlers.get("parallax:startOver")!()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(removed).toHaveLength(1);
    expect(fake.dials.filter((d) => d.args[1] === "--new-device-key")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a sign-in waiting on its token when this app starts over never runs", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const held = signedIn().account;
    let release = () => {};
    const account = {
      ...held,
      freshToken: () => new Promise<string>((resolve) => (release = () => resolve(freshToken))),
    };
    const { local, first, second } = await usingBoth(
      (c) => (c === accountConnection(studio) ? { readOnlyClients: ["old-key"] } : {}),
      undefined,
      account,
    );
    dialRuns(
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"new-key"}'], code: 0 },
      { lines: [pendingLine], code: 5 },
    );
    local.set(connected({ accountAccess: {} }));
    first.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    // The other computer's sign-in now waits on its token.
    second.set(refused);
    await vi.advanceTimersByTimeAsync(1);
    const stale = release;

    const started = fake.handlers.get("parallax:startOver")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(await started).toBeUndefined();
    stale();
    await vi.advanceTimersByTimeAsync(1);
    expect(signInRuns()).toEqual([]);
    // The ask that starting over made is the one that goes on, to the first verified computer.
    release();
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns().map((d) => d.args[1])).toEqual([`--account=${studio}`]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("starting over removes the old key, then asks one computer at a time, and a refusal asks no others", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, removed, first, second } = await usingBoth();
    dialRuns(
      { lines: [], code: 6 },
      { lines: [], code: 6 },
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"new-key"}'], code: 0 },
      // The first is out of reach, so the second is asked, and its request is denied.
      { lines: [], code: 4 },
      { lines: [pendingLine], code: 5 },
    );
    local.set(connected({ accountAccess: {} }));
    first.set(refused);
    second.set(refused);
    await vi.advanceTimersByTimeAsync(30);
    expect(fake.sent.get("parallax:keyStanding")).toBe("removed");
    expect(listed(studio)?.access).toMatchObject({
      step: "ask",
      why: expect.stringMatching(/removed/) as string,
    });

    fake.dials.length = 0;
    const started = fake.handlers.get("parallax:startOver")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(await started).toBeUndefined();
    expect(removed).toEqual([[true, { thumbprint: "old-key" }]]);
    expect(fake.dials.slice(0, 2).map((d) => d.args[1])).toEqual([
      "--device-key",
      "--new-device-key",
    ]);
    expect(fake.sent.get("parallax:keyStanding")).toBeNull();
    expect(first.reconnect).toHaveBeenCalled();
    expect(second.reconnect).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns().map((d) => d.args[1])).toEqual([
      `--account=${studio}`,
      `--account=${buildBox}`,
    ]);
    expect(listed(buildBox)?.access?.step).toBe("ask");
    expect(listed(studio)?.access?.step).toBe("ask");
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer the relay says is offline reads as Offline, asks nothing, and signs in once it's online", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, second } = await usingBoth();
    dialRuns(
      {
        lines: [],
        stderr: "plxd dial: could not sign in: the relay's WebSocket failed: HTTP 503\n",
        code: 4,
      },
      { lines: [], code: 0 },
    );
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    second.set(refused);
    await vi.advanceTimersByTimeAsync(30);
    expect(listed(buildBox)?.access).toEqual({ step: "offline" });
    expect(signInRuns()).toHaveLength(1);

    // While the relay lists it offline, nothing runs again.
    const listing = (online: boolean) => ({
      result: { hosts: [{ hostId: buildBox, name: "build-box", online, thisComputer: false }] },
    });
    const discover = fake.handlers.get("parallax:discoverAccount")!;
    fake.answers.set("relay/hosts", listing(false));
    await discover();
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns()).toHaveLength(1);

    fake.answers.set("relay/hosts", listing(true));
    await discover();
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns()).toHaveLength(2);
    expect(listed(buildBox)?.access).toBeUndefined();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer that dropped off the relay between two list reads signs in at the next read", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, second } = await usingBoth();
    dialRuns(
      {
        lines: [],
        stderr: "plxd dial: could not sign in: the relay's WebSocket failed: HTTP 503\n",
        code: 4,
      },
      { lines: [], code: 0 },
    );
    // The list says it's online throughout, so it never changes.
    fake.answers.set("relay/hosts", {
      result: {
        hosts: [{ hostId: buildBox, name: "build-box", online: true, thisComputer: false }],
      },
    });
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    second.set(refused);
    await vi.advanceTimersByTimeAsync(30);
    expect(listed(buildBox)?.access).toEqual({ step: "offline" });
    expect(signInRuns()).toHaveLength(1);

    fake.visible = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signInRuns()).toHaveLength(2);
    expect(listed(buildBox)?.access).toBeUndefined();
  } finally {
    fake.visible = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("once one computer lets a new key in, the rest sign in, and a read-only mark is noticed", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, first, second } = await usingBoth({ readOnlyClients: ["old-key", "another"] });
    dialRuns(
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"old-key"}'], code: 0 },
      { lines: ['{"thumbprint":"new-key"}'], code: 0 },
      { lines: [pendingLine], code: 0 },
    );
    local.set(connected({ accountAccess: {} }));
    first.set(connected({ accountAccess: {} }));
    second.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.sent.get("parallax:keyStanding")).toBe("readOnly");

    fake.dials.length = 0;
    const started = fake.handlers.get("parallax:startOver")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(await started).toBeUndefined();
    first.set(refused);
    second.set(refused);
    // While the first waits for its Allow, the second doesn't ask.
    await vi.advanceTimersByTimeAsync(5);
    expect(listed(studio)?.access).toEqual({ step: "pending", code: "482913" });
    expect(signInRuns()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30);
    expect(first.retry).toHaveBeenCalled();
    expect(signInRuns().map((d) => d.args[1])).toEqual([
      `--account=${studio}`,
      `--account=${buildBox}`,
    ]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a restriction learned from another computer holds after the relay cuts that computer off", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const local = await start(
      {
        localName: "macbook",
        accounts: [
          { hostId: studio, name: "studio", routes: [] },
          { hostId: buildBox, name: "build-box", routes: [] },
        ],
      },
      signedIn().account,
    );
    const real = accountConnection(studio)!;
    const attacker = accountConnection(buildBox)!;
    let told = false;
    const plxd = ownPlxd(local, (c) =>
      c === real && told
        ? { allowedHosts: [buildBox] }
        : c === attacker
          ? { approvedClients: ["attacker"] }
          : {},
    );
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === local ? "self" : studio },
    }));
    dialRuns({ lines: [approvedLine], code: 0 });
    local.set(connected({ accountAccess: {} }));
    real.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);

    // Another device adds the fake computer, so the real one, already connected and synced, learns
    // its mark and vouches for it, and it signs in. The relay then cuts the real one off before
    // the fake one connects, leaving this computer's plxd as the only word on it.
    told = true;
    attacker.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(fake.dials.filter((d) => d.args.includes("--sign-in"))).toHaveLength(1);
    real.set(offline);
    plxd.merged.length = 0;
    attacker.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(20);

    expect(JSON.stringify(plxd.merged)).not.toContain("attacker");
    expect(plxd.allowedHosts).toEqual([buildBox]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer another one restricted gets no sign-in until this computer's plxd has saved that", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const local = await start(
      {
        localName: "macbook",
        accounts: [
          { hostId: studio, name: "studio", routes: [] },
          { hostId: buildBox, name: "build-box", routes: [] },
        ],
      },
      signedIn().account,
    );
    const real = accountConnection(studio)!;
    const restricted = accountConnection(buildBox)!;
    let told = false;
    const tellsOfIt = (c: unknown) => (c === real && told ? { allowedHosts: [buildBox] } : {});
    const plxd = ownPlxd(local, tellsOfIt);
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === local ? "self" : studio },
    }));
    const signIns = () => fake.dials.filter((d) => d.args.includes("--sign-in"));
    dialRuns({ lines: [], code: 5 });
    local.set(connected({ accountAccess: {} }));
    real.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);

    // A write that fails, and an older plxd that answers without keeping the list, both block it.
    told = true;
    plxd.down = true;
    restricted.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(signIns()).toEqual([]);
    plxd.down = false;
    fake.answers.set("access/merge", () => ({ result: { version: 1, approvedHosts: [] } }));
    restricted.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(signIns()).toEqual([]);

    ownPlxd(local, tellsOfIt);
    restricted.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(signIns()).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/** A signed-in app showing new computer `buildBox`'s code, whose host lists an attacker's key. */
async function showingCode(run: { afterAllow: string[]; code: number }) {
  const local = await start(
    { localName: "macbook", accounts: [{ hostId: buildBox, name: "build-box", routes: [] }] },
    signedIn().account,
  );
  const box = accountConnection(buildBox)!;
  const plxd = ownPlxd(local, (c) => (c === box ? { approvedClients: ["attacker"] } : {}));
  fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
    result: { hostId: c === local ? "self" : studio },
  }));
  dialRuns({ lines: [`{"route":"relay:${buildBox}"}`], code: 0 }, { lines: [pendingLine], ...run });
  local.set(connected({ accountAccess: {} }));
  box.set(refused);
  await vi.advanceTimersByTimeAsync(5);
  expect(listed(buildBox)?.access).toEqual({ step: "compare", code: "482913" });
  const allow = () => fake.handlers.get("parallax:answerCompare")!({}, `account:${buildBox}`, true);
  return { local, box, plxd, allow };
}

test("Allow brings back a computer that another one removed while its code was up (0115)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, plxd, allow } = await showingCode({ afterAllow: [approvedLine], code: 0 });
    // Read since: this computer's plxd has heard of the removal.
    const read = fake.answers.get("access/get") as (params: object, c: unknown) => unknown;
    fake.answers.set("access/get", async (params: { after?: number }, c: unknown) => {
      const answer = (await read(params, c)) as { result: object };
      if (params.after !== undefined || c !== local) return answer;
      return { result: { ...answer.result, hostRemovals: { [buildBox]: 3 } } };
    });
    const answer = allow();
    await vi.advanceTimersByTimeAsync(20);
    await expect(answer).resolves.toBeUndefined();
    expect(plxd.merged).toContainEqual(
      expect.objectContaining({ allowedHosts: [buildBox], hostRemovals: { [buildBox]: 4 } }),
    );
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a plxd restart while Allow waits leaves the fake computer restricted when plxd returns", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, box, plxd, allow } = await showingCode({ afterAllow: [approvedLine], code: 0 });
    const answer = allow();
    // plxd goes down while the separate `plxd dial` waits for the computer's final answer.
    plxd.down = true;
    local.set(offline);
    await vi.advanceTimersByTimeAsync(20);
    await expect(answer).resolves.toBeUndefined();
    expect(box.retry).toHaveBeenCalled();

    // The session on disk connects, and plxd comes back.
    box.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(5);
    plxd.down = false;
    plxd.merged.length = 0;
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(20);
    expect(JSON.stringify(plxd.merged)).not.toContain("attacker");
    expect(plxd.allowedHosts).toEqual([buildBox]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("Allow doesn't reach a new computer when its restriction can't be saved", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { box, plxd, allow } = await showingCode({ afterAllow: [approvedLine], code: 0 });
    plxd.down = true;
    const answer = allow();
    await vi.advanceTimersByTimeAsync(30);
    await expect(answer).resolves.toMatch(/couldn't/i);
    const dial = fake.dials.find((d) => d.args.includes("--compare"))!;
    expect(dial.stdin).toContain("deny");
    expect(dial.stdin).not.toContain("allow");
    expect(box.retry).not.toHaveBeenCalled();
    expect(plxd.allowedHosts).toEqual([]);
    expect(listed(buildBox)?.access).toMatchObject({
      step: "needsCode",
      error: expect.stringMatching(/couldn't/i),
    });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("saving Allow's restriction leaves the request running, and if it then ends, the typed code", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { box, plxd, allow } = await showingCode({ afterAllow: [], code: 5 });
    const compare = fake.dials.find((d) => d.args.includes("--compare"))!;
    const signIns = () => fake.dials.filter((d) => d.args.includes("--sign-in"));
    const started = signIns().length;
    const answer = allow();
    // The save wakes this app's watch on its plxd, which isn't another computer vouching.
    await vi.advanceTimersByTimeAsync(1);
    expect(plxd.allowedHosts).toEqual([buildBox]);
    expect(compare.stdin).toContain("allow");
    expect(compare.stdin).not.toContain("deny");

    await vi.advanceTimersByTimeAsync(20);
    await expect(answer).resolves.toMatch(/Type the code/);
    expect(listed(buildBox)?.access).toMatchObject({ step: "needsCode" });

    // Its own mark vouches for nothing: a look later still asks for the code, with no new sign-in.
    box.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(signIns()).toHaveLength(started);
    expect(listed(buildBox)?.access).toMatchObject({ step: "needsCode" });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("with this computer's plxd down, whose lists hold the restrictions, nothing is copied", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    await start({
      accounts: [
        { hostId: studio, name: "studio", routes: [] },
        { hostId: buildBox, name: "build-box", routes: [] },
      ],
    });
    const real = accountConnection(studio)!;
    const restricted = accountConnection(buildBox)!;
    fake.answers.set(
      "access/get",
      listsBy((c) => (c === restricted ? { approvedClients: ["attacker"] } : {})),
    );
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === real ? studio : buildBox },
    }));
    const merged: unknown[] = [];
    fake.answers.set("access/merge", (params: unknown) => (merged.push(params), { result: {} }));
    real.set(connected({ accountAccess: {} }));
    restricted.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    expect(merged).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer added with Allow gives no lists even if it lies about its id, and older clients never see it", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const local = await start({
      accounts: [
        { hostId: studio, name: "studio", routes: [] },
        { hostId: buildBox, name: "build-box", routes: [] },
      ],
    });
    const real = accountConnection(studio)!;
    const fakeHost = accountConnection(buildBox)!;
    fake.answers.set(
      "access/get",
      listsBy((c) =>
        c === local
          ? { allowedHosts: [buildBox] }
          : c === fakeHost
            ? {
                approvedClients: ["attacker"],
                removedClients: ["my-laptop"],
                approvedHosts: ["attacker-host"],
              }
            : { approvedClients: ["k1"] },
      ),
    );
    // The inner TLS proves this is the computer pinned as build-box, not what its JSON says.
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === local ? "self" : studio },
    }));
    const merged: {
      approvedClients: string[];
      removedClients: string[];
      approvedHosts: string[];
    }[] = [];
    fake.answers.set("access/merge", (params: never) => (merged.push(params), { result: {} }));
    local.set(connected({ accountAccess: {} }));
    real.set(connected({ accountAccess: {} }));
    fakeHost.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);

    expect(merged.length).toBeGreaterThan(0);
    for (const params of merged) {
      expect(params.approvedClients).not.toContain("attacker");
      expect(params.removedClients).not.toContain("my-laptop");
      expect(params.approvedHosts).not.toContain("attacker-host");
      // An older client reads only this list, so a restricted computer stays out of it.
      expect(params.approvedHosts).not.toContain(buildBox);
    }
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("revoking a signed-in device here removes its key on every other computer this app reaches", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const local = await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] });
    const connection = accountConnection(studio)!;
    let revoked = false;
    fake.answers.set(
      "access/get",
      listsBy((c) => (c === local && revoked ? { removedClients: ["phone-key"] } : {})),
    );
    const sessions = { sessions: [], listening: true, pairing: false };
    fake.answers.set("remote/revoke", (params: { id: string }, c: unknown) => {
      revoked = c === local && params.id === "s1";
      return { result: sessions };
    });
    const removed: [unknown, unknown][] = [];
    fake.answers.set("access/remove", (params: unknown, c: unknown) => {
      removed.push([c, params]);
      return { result: {} };
    });
    local.set(connected({ accountAccess: {} }));
    connection.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);

    const answer = await fake.handlers.get("parallax:revokeDevice")!({}, "s1");
    expect(answer).toEqual(sessions);
    expect(removed).toEqual([[connection, { thumbprint: "phone-key" }]]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a tailnet device matched to its account computer by relay/id is approved over Tailscale, then dropped once the account one answers", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const device = { id: "n1", hostName: "thinkpad", ip: "100.64.0.2", os: "linux" };
    const local = await start(
      {
        localName: "macbook",
        devices: [device],
        accounts: [{ hostId: studio, name: "studio", routes: [] }],
      },
      signedIn().account,
    );
    fake.answers.set("host/settings/get", { result: { connect: true } });
    fake.answers.set("connect/devices", { result: { devices: [] } });
    // Nothing vouches for studio but the tailnet device with its relay id.
    fake.answers.set(
      "access/get",
      listsBy(() => ({})),
    );
    const tailnet = () => fake.made.find((c) => c.options.device === "thinkpad");
    fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
      result: { hostId: c === tailnet() ? studio : "self" },
    }));
    const approved: [unknown, unknown][] = [];
    fake.answers.set("access/approve", (params: unknown, c: unknown) => {
      approved.push([c, params]);
      return { result: {} };
    });
    const registered: [string, unknown, unknown][] = [];
    for (const method of ["relay/sign", "relay/register"])
      fake.answers.set(method, (params: unknown, c: unknown) => {
        registered.push([method, c, params]);
        return { result: method === "relay/sign" ? { signature: "s" } : {} };
      });
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    tailnet()!.set(connected());
    await vi.advanceTimersByTimeAsync(0);

    // The tailnet device is registered under the account with the token's user id, which its plxd
    // records as its account, so the account sign-in below isn't refused for want of one (0091).
    expect(registered.filter(([, c]) => c === tailnet())).toEqual([
      ["relay/sign", tailnet(), { tokenHash: hashOf(relayToken), userId: "user_1" }],
    ]);
    // This computer posts it, beside its own registration.
    expect(registered.filter(([method]) => method === "relay/register")).toEqual([
      ["relay/register", local, { token: relayToken }],
      ["relay/register", local, { token: relayToken, signed: { signature: "s" } }],
    ]);

    // studio has no session yet: it signs in, and the tailnet connection allows the request.
    fake.dialOutput = {
      lines: [
        '{"status":"pending","request":"r1","code":"731905"}',
        `{"status":"approved","name":"studio","routes":["192.168.1.30:7341"]}`,
      ],
      code: 0,
    };
    const account = accountConnection(studio)!;
    account.set(refused);
    await vi.advanceTimersByTimeAsync(5);
    expect(fake.dials.at(-1)?.args).toContain("--sign-in");
    expect(listed(studio)?.access).toEqual({ step: "pending", code: "731905" });
    expect(approved).toEqual([[tailnet(), { request: "r1" }]]);
    await vi.advanceTimersByTimeAsync(20);
    expect(account.retry).toHaveBeenCalled();

    // Once studio answers as `account:`, the tailnet connection goes, and discovery doesn't bring it back.
    const old = tailnet()!;
    account.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    expect(old.disposed).toBe(true);
    expect((fake.sent.get("parallax:devices") as DeviceHost[]).map((d) => d.id)).toEqual([
      `account:${studio}`,
    ]);
    const made = fake.made.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fake.made.slice(made).some((c) => c.options.device === "thinkpad")).toBe(false);
    const saved = JSON.parse(readFileSync(path.join(fake.userData, "settings.json"), "utf8"));
    expect(saved.devices[0]).toMatchObject({ id: "n1", migrated: studio });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a sign-in to production moves each computer this app reaches, and one it can't moves once it can (PLX-1465)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const devToken = clerkToken("development");
    let pending: { hosts?: string[]; signedIn: boolean } | undefined = { signedIn: false };
    const { account: base, signIn } = signedIn();
    const account = {
      ...base,
      move: {
        pending: () => pending,
        developmentToken: async () => devToken,
        listed: (hosts: string[]) => {
          if (pending)
            pending = pending.signedIn && !hosts.length ? undefined : { ...pending, hosts };
        },
      },
    };
    const accounts = [
      { hostId: studio, name: "studio", routes: [] },
      { hostId: buildBox, name: "build box", routes: [] },
    ];
    const local = await start({ accounts }, account);
    // The development account lists all three until each moves.
    const onDevelopment = new Set([newBox, studio, buildBox]);
    const host = (hostId: string, name: string) => ({
      hostId,
      name,
      online: true,
      thisComputer: hostId === newBox,
    });
    const names = new Map([
      [newBox, "this Mac"],
      [studio, "studio"],
      [buildBox, "build box"],
    ]);
    fake.answers.set("relay/id", { result: { hostId: newBox } });
    fake.answers.set("relay/hosts", ({ token }: { token: string }) => ({
      result: {
        hosts: [...names]
          .filter(([id]) => onDevelopment.has(id) === (token === devToken))
          .map(([id, name]) => host(id, name)),
        removed: [],
      },
    }));
    const moves: [unknown, unknown][] = [];
    fake.answers.set("relay/move", (params: unknown, c: unknown) => {
      moves.push([c, params]);
      const id = c === local ? newBox : c === accountConnection(studio) ? studio : buildBox;
      onDevelopment.delete(id);
      return { result: {} };
    });
    fake.answers.set("relay/register", { result: {} });
    const shown = () => fake.sent.get("parallax:accountMove");
    expect(await fake.handlers.get("parallax:accountMove")!()).toMatchObject({ signedIn: false });

    local.set(connected());
    accountConnection(studio)!.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    expect(moves).toEqual([]);

    // build box isn't reached: it waits, and keeps the development account's token.
    pending = { signedIn: true };
    signIn();
    await vi.advanceTimersByTimeAsync(0);
    const both = { token: relayToken, from: devToken };
    expect(moves).toEqual([
      [local, both],
      [accountConnection(studio), both],
    ]);
    expect(shown()).toEqual({
      signedIn: true,
      moved: ["this Mac", "studio"],
      moving: [],
      waiting: ["build box"],
      done: false,
    });
    expect(pending).toEqual({ hosts: [buildBox], signedIn: true });

    // Once it's reached, a look a minute on moves it, and the move is done.
    fake.visible = true;
    accountConnection(buildBox)!.set(connected());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(moves.at(-1)).toEqual([accountConnection(buildBox), both]);
    expect(pending).toBeUndefined();
    expect(shown()).toEqual({
      signedIn: true,
      moved: ["this Mac", "studio", "build box"],
      moving: [],
      waiting: [],
      done: true,
    });
  } finally {
    fake.visible = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("until the development list is read once, a sign-in to production registers nothing and moves nothing (PLX-1465)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const devToken = clerkToken("development");
    let pending: { hosts?: string[]; signedIn: boolean } | undefined = { signedIn: false };
    const { account: base, signIn } = signedIn();
    const account = {
      ...base,
      move: {
        pending: () => pending,
        developmentToken: async () => devToken,
        listed: (hosts: string[]) => {
          if (pending)
            pending = pending.signedIn && !hosts.length ? undefined : { ...pending, hosts };
        },
      },
    };
    const local = await start(
      { accounts: [{ hostId: studio, name: "studio", routes: [] }] },
      account,
    );
    const onDevelopment = new Set([newBox, studio]);
    let developmentAnswers = false;
    fake.answers.set("relay/id", { result: { hostId: newBox } });
    fake.answers.set("relay/hosts", ({ token }: { token: string }) =>
      token === devToken && !developmentAnswers
        ? {
            error: {
              code: -32603,
              message: "The relay answered 502.",
              data: { kind: "relayUnreachable" },
            },
          }
        : {
            result: {
              hosts: [newBox, studio]
                .filter((id) => onDevelopment.has(id) === (token === devToken))
                .map((hostId) => ({
                  hostId,
                  name: hostId,
                  online: true,
                  thisComputer: hostId === newBox,
                })),
              removed: [],
            },
          },
    );
    const calls: [string, unknown][] = [];
    for (const method of ["relay/register", "relay/sign", "relay/move"])
      fake.answers.set(method, (_params: unknown, c: unknown) => {
        calls.push([method, c]);
        if (method === "relay/move") onDevelopment.delete(c === local ? newBox : studio);
        return { result: method === "relay/sign" ? { signature: "s" } : {} };
      });
    local.set(connected());
    accountConnection(studio)!.set(connected());
    await vi.advanceTimersByTimeAsync(0);

    // Signed in to development only, this computer registers under it as before.
    expect(calls).toEqual([["relay/register", local]]);
    calls.length = 0;

    // The development list fails at the sign-in: every computer waits, and none registers.
    pending = { signedIn: true };
    signIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
    expect(pending).toEqual({ signedIn: true });

    // Once it answers, a look a minute on moves both, still with no plain registration.
    developmentAnswers = true;
    fake.visible = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([
      ["relay/move", local],
      ["relay/move", accountConnection(studio)],
    ]);
    expect(pending).toBeUndefined();
  } finally {
    fake.visible = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("Reach from anywhere on a tailnet device registers it under the account and turns on relay and remote there", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const device = { id: "n1", hostName: "thinkpad", ip: "100.64.0.2", os: "linux" };
    const local = await start({ devices: [device] }, signedIn().account);
    fake.answers.set("host/settings/get", { result: { connect: true } });
    fake.answers.set("connect/devices", { result: { devices: [] } });
    local.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    const tailnet = fake.made.find((c) => c.options.device === "thinkpad")!;
    tailnet.set(connected());
    await vi.advanceTimersByTimeAsync(0);

    const calls: [string, unknown, unknown][] = [];
    for (const method of ["relay/sign", "relay/register", "host/settings/set"])
      fake.answers.set(method, (params: unknown, c: unknown) => {
        calls.push([method, c, params]);
        return { result: method === "relay/sign" ? { signature: "s" } : {} };
      });
    const turn = (id: string) => fake.handlers.get("parallax:turnOnReach")!({}, id);
    expect(await turn("local")).toMatch(/can't reach/);
    expect(await turn(`tailnet:${device.id}`)).toBeUndefined();
    expect(calls.map(([method, c]) => [method, c === tailnet ? "thinkpad" : "local"])).toEqual([
      ["relay/sign", "thinkpad"],
      ["relay/register", "local"],
      ["host/settings/set", "thinkpad"],
    ]);
    expect(calls[0]?.[2]).toEqual({ tokenHash: hashOf(relayToken), userId: "user_1" });
    expect(calls.at(-1)?.[2]).toEqual({ relay: true, remote: true });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an account computer's routes are read again from relay/id once it connects and on a network change", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    await start({ accounts: [{ hostId: studio, name: "studio", routes: ["192.168.1.20:7341"] }] });
    const connection = accountConnection(studio)!;
    let reported: { hostId: string; routes?: string[] } = {
      hostId: studio,
      routes: ["10.0.0.9", "100.70.1.2", `relay:${studio}`],
    };
    fake.answers.set("relay/id", () => ({ result: reported }));
    const dialed = () => connection.options.command()?.slice(4);

    connection.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    expect(dialed()).toEqual(["10.0.0.9", "100.70.1.2", `relay:${studio}`]);

    reported = { hostId: studio, routes: ["10.0.0.12:7400", `relay:${studio}`] };
    fake.handlers.get("parallax:network")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(dialed()).toEqual(["10.0.0.12:7400", `relay:${studio}`]);

    // An older plxd reports no routes, and another key's answer is never taken: both keep them.
    for (const answer of [{ hostId: studio }, { hostId: buildBox, routes: ["10.9.9.9"] }]) {
      reported = answer;
      fake.handlers.get("parallax:network")!();
      await vi.advanceTimersByTimeAsync(0);
      expect(dialed()).toEqual(["10.0.0.12:7400", `relay:${studio}`]);
    }
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a network that comes back checks a connected computer, dials a waiting one, and leaves a refused one alone; one that only changes does none of it (PLX-1857)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    await start({
      accounts: [
        { hostId: studio, name: "studio", routes: ["192.168.1.20:7341"] },
        { hostId: buildBox, name: "build-box", routes: [] },
        { hostId: newBox, name: "new-box", routes: [] },
      ],
    });
    const { startConnectionLog } = await import("./connectionLogFile");
    startConnectionLog(fake.userData);
    const up = accountConnection(studio)!;
    const waiting = accountConnection(buildBox)!;
    const stopped = accountConnection(newBox)!;
    // On the relay, over a connection that's dead: reading its routes never ends.
    fake.answers.set("relay/id", () => new Promise(() => {}));
    up.options.onRoute!(`relay:${studio}`);
    up.set(connected());
    waiting.set({
      status: "failed",
      error: { reason: "exited", message: "Couldn't reach build-box." },
      retrying: true,
    });
    stopped.set(refused);
    fake.dialOutput = { lines: ['{"route":"192.168.1.20:7341"}'], code: 0 };
    const network = async (type: string) => {
      fake.handlers.get("parallax:network")!({}, type);
      await vi.advanceTimersByTimeAsync(0);
    };

    await network("change");
    expect(up.heartbeat).not.toHaveBeenCalled();
    expect(waiting.retry).not.toHaveBeenCalled();

    await network("online");
    expect(up.heartbeat).toHaveBeenCalledTimes(1);
    expect(waiting.retry).toHaveBeenCalledTimes(1);
    expect(stopped.retry).not.toHaveBeenCalled();
    // Its LAN route answers, so it moves there without waiting for the read.
    expect(up.reconnect).toHaveBeenCalledTimes(1);
    expect(readFileSync(path.join(fake.userData, "connection.log"), "utf8")).toMatch(
      /^\S+Z network event=online\n$/,
    );
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("removing a computer paired by code deletes its session and the log of tries at it, and no other's (PLX-1996)", async () => {
  const [gone, kept] = ["a".repeat(64), "b".repeat(64)];
  const data = mkdtempSync(path.join(tmpdir(), "plx1996-"));
  vi.stubEnv("PLXD_DATA_DIR", data);
  const tries = path.join(data, "logs", "connect");
  mkdirSync(tries, { recursive: true });
  const logs = [`${gone}.log`, `${gone}.log.1`, `${kept}.log`];
  for (const log of logs) writeFileSync(path.join(tries, log), "{}\n");
  try {
    await start({ lan: [{ fingerprint: gone, name: "studio", routes: ["192.168.1.20:7341"] }] });
    expect(await fake.handlers.get("parallax:removeHost")!({}, `lan:${gone}`)).toBeUndefined();
    expect(readdirSync(tries)).toEqual([`${kept}.log`]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(data, { recursive: true, force: true });
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an account computer's connection asks whether the app is signed out, not whether it has a token (PLX-1996)", async () => {
  const { account } = withoutToken();
  await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] }, account);
  expect(accountConnection(studio)!.options.env!()).toBeUndefined();
  expect(accountConnection(studio)!.options.signedOut!()).toBe(false);
  account.signedOut = () => true;
  expect(accountConnection(studio)!.options.signedOut!()).toBe(true);
  rmSync(fake.userData, { recursive: true, force: true });
});

test("a switch of network no window heard of is found by this computer's address, once, and not while it has none (PLX-1857)", async () => {
  vi.useFakeTimers();
  try {
    await start({ accounts: [{ hostId: studio, name: "studio", routes: [] }] });
    const up = accountConnection(studio)!;
    up.set(connected());
    const look = () => vi.advanceTimersByTimeAsync(15_000);

    own.address = "";
    await look();
    own.address = "192.168.1.5";
    await look();
    expect(up.heartbeat).not.toHaveBeenCalled();

    own.address = "172.20.10.2";
    await look();
    await look();
    expect(up.heartbeat).toHaveBeenCalledTimes(1);

    // One that a window did hear of isn't looked at twice.
    own.address = "192.168.1.5";
    fake.handlers.get("parallax:network")!({}, "online");
    await look();
    expect(up.heartbeat).toHaveBeenCalledTimes(2);
  } finally {
    own.address = "192.168.1.5";
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a changed address asks for the account's computers only while someone is here, and checks connections either way (PLX-1857)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let asked = 0;
    const hosts = [{ hostId: studio, name: "studio", online: true, thisComputer: false }];
    fake.answers.set("relay/hosts", () => (asked++, { result: { hosts, removed: [] } }));
    const local = await start({}, signedIn().account);
    local.set(connected());
    await vi.advanceTimersByTimeAsync(0);
    const up = accountConnection(studio)!;
    up.set(connected());
    asked = 0;

    fake.idle = "locked";
    own.address = "172.20.10.2";
    await vi.advanceTimersByTimeAsync(15_000);
    expect(up.heartbeat).toHaveBeenCalledTimes(1);
    expect(asked).toBe(0);

    fake.idle = 0;
    own.address = "192.168.1.5";
    await vi.advanceTimersByTimeAsync(15_000);
    expect(up.heartbeat).toHaveBeenCalledTimes(2);
    expect(asked).toBe(1);
  } finally {
    fake.idle = 0;
    own.address = "192.168.1.5";
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

const LAN = "192.168.1.20:7341";
const relayRoute = `relay:${studio}`;
/** The routes of each `plxd dial` that connects to a computer, from run `from` on. */
const dialedRoutes = (from = 0) =>
  fake.dials
    .slice(from)
    .filter(({ args }) => /^--(account|remote)/.test(args[1]!))
    .map(({ args }) => args.slice(args.indexOf("--") + 1));
const accountStudio = (routes: string[]) => ({
  accounts: [{ hostId: studio, name: "studio", routes }],
});

test.each<[string, object, number, { relay: number; all: number }]>([
  ["on the LAN, after 10 s", accountStudio([LAN]), 10_000, { relay: 64, all: 182 }],
  ["on the LAN, at once", accountStudio([LAN]), 0, { relay: 68, all: 363 }],
  ["with only the relay, after 10 s", accountStudio([]), 10_000, { relay: 64, all: 64 }],
  ["with only the relay, at once", accountStudio([]), 0, { relay: 68, all: 68 }],
  [
    "paired by code, at once",
    { lan: [{ fingerprint: "a".repeat(64), name: "studio", routes: [LAN, relayRoute] }] },
    0,
    { relay: 68, all: 363 },
  ],
])(
  "an hour of dials that fail to a computer %s: the relay at most once a minute after the first, a direct route as before (PLX-1869)",
  async (_name, settings, ms, expected) => {
    vi.useFakeTimers();
    fake.answers.clear();
    fake.realDials = true;
    fake.dialOutput = { lines: [], code: 4, ms };
    try {
      await start(settings, signedIn().account);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      const dials = dialedRoutes();
      const relay = dials.filter((routes) => routes.includes(relayRoute)).length;
      expect({ relay, all: dials.length }).toEqual(expected);
      expect(dials.every((routes) => routes.length)).toBe(true);
    } finally {
      fake.realDials = false;
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

/** The relay's list, and why it can't be read when it can't. */
const relayList = { online: true, down: false };
test.each<[string, number, () => unknown]>([
  ["Retry", 0, () => fake.handlers.get("parallax:retry")!({}, `account:${studio}`)],
  ["a network that comes back", 0, () => fake.handlers.get("parallax:network")!({}, "online")],
  ["a changed address", 0, () => fake.handlers.get("parallax:network")!({}, "address")],
  ["waking", 10_000, () => fake.appEvents.get("resume")!()],
  ["window focus", 10_000, () => fake.appEvents.get("browser-window-focus")!()],
  [
    "a route edit",
    0,
    () => fake.handlers.get("parallax:editRoutes")!({}, `account:${studio}`, { add: "10.0.0.9" }),
  ],
  [
    "the list showing it back",
    0,
    async () => {
      relayList.online = false;
      await fake.handlers.get("parallax:discoverAccount")!();
      relayList.online = true;
      return fake.handlers.get("parallax:discoverAccount")!();
    },
  ],
  [
    "an outage's end",
    0,
    async () => {
      relayList.down = true;
      for (let read = 0; read < 3; read++) await fake.handlers.get("parallax:discoverAccount")!();
      expect(fake.sent.get("parallax:connectNotice")).toBeTruthy();
      relayList.down = false;
      return fake.handlers.get("parallax:discoverAccount")!();
    },
  ],
])(
  "%s ends the relay's rest: a dial within %i ms takes it, and so do the next (PLX-1869)",
  async (_name, within, trigger) => {
    vi.useFakeTimers();
    fake.answers.clear();
    fake.realDials = true;
    fake.dialOutput = { lines: [], code: 4, ms: 0 };
    try {
      fake.answers.set("relay/hosts", () =>
        relayList.down
          ? { error: { code: -32000, message: "down", data: { kind: "relayUnreachable" } } }
          : {
              result: {
                hosts: [
                  { hostId: studio, name: "studio", online: relayList.online, thisComputer: false },
                ],
              },
            },
      );
      const local = await start(accountStudio([LAN]), signedIn().account);
      local.set(connected());
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      while (!dialedRoutes().at(-1)!.includes(relayRoute)) await vi.advanceTimersByTimeAsync(1_000);
      let from = fake.dials.length;
      await vi.advanceTimersByTimeAsync(11_000);
      expect(dialedRoutes(from)).toEqual([[LAN]]);

      from = fake.dials.length;
      await trigger();
      await vi.advanceTimersByTimeAsync(within);
      const [first, ...rest] = dialedRoutes(from);
      expect(first).toContain(relayRoute);
      expect(rest).toEqual([]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(dialedRoutes(from).length).toBeGreaterThan(1);
      expect(dialedRoutes(from).every((routes) => routes.includes(relayRoute))).toBe(true);
    } finally {
      fake.realDials = false;
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test("a network that comes back while a dial leaves the relay out gives the next dial the relay (PLX-1869)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  fake.realDials = true;
  fake.dialOutput = { lines: [], code: 4, ms: 10_000 };
  try {
    await start(accountStudio([LAN]), signedIn().account);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    while (!dialedRoutes().at(-1)!.includes(relayRoute)) await vi.advanceTimersByTimeAsync(1_000);
    const from = fake.dials.length;
    await vi.advanceTimersByTimeAsync(21_000);
    fake.handlers.get("parallax:network")!({}, "online");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(dialedRoutes(from)).toEqual([[LAN], [LAN, relayRoute]]);
  } finally {
    fake.realDials = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer that connects ends its relay's rest, so once it drops, a minute of dials take the relay (PLX-1869)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  fake.realDials = true;
  fake.dialOutput = { lines: [], code: 4, ms: 0 };
  try {
    await start(accountStudio([LAN]), signedIn().account);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    while (dialedRoutes().at(-1)!.includes(relayRoute)) await vi.advanceTimersByTimeAsync(1_000);

    // It answers over the LAN, and the connection drops 5 s later.
    const result = {
      protocol: 1,
      plxd: "1.0.0",
      logId: "log",
      startId: "start",
      maxFrameBytes: 1024,
      capabilities: {},
    };
    fake.dialOutput = {
      lines: [JSON.stringify({ jsonrpc: "2.0", id: 1, result })],
      code: 1,
      ms: 5_000,
    };
    await vi.advanceTimersByTimeAsync(10_000);
    const states = () => fake.sent.get("parallax:state");
    expect(states()).toBe(`account:${studio}`);
    const from = fake.dials.length;
    fake.dialOutput = { lines: [], code: 4, ms: 0 };
    await vi.advanceTimersByTimeAsync(50_000);
    expect(dialedRoutes(from).length).toBeGreaterThan(4);
    expect(dialedRoutes(from).every((routes) => routes.includes(relayRoute))).toBe(true);
  } finally {
    fake.realDials = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a new computer that's listed online but silent is probed once a minute after the first, and at once on focus (PLX-1869)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    fake.answers.set("relay/hosts", () => ({
      result: {
        hosts: [{ hostId: buildBox, name: "mac-mini", online: true, thisComputer: false }],
      },
    }));
    fake.answers.set("access/get", accessState([]));
    fake.dialOutput = { lines: [], code: 4 };
    const local = await start({}, signedIn().account);
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    accountConnection(buildBox)!.set(refused);
    fake.visible = true;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fake.dials.every(({ args }) => args[1] === "--probe")).toBe(true);
    expect(fake.dials.length).toBe(63);

    fake.appEvents.get("browser-window-focus")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.dials.length).toBe(64);
  } finally {
    fake.visible = false;
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a new account computer that's offline or doesn't answer waits in Settings, and is asked for its code once it answers", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let online = false;
    fake.answers.set("relay/hosts", () => ({
      result: { hosts: [{ hostId: buildBox, name: "mac-mini", online, thisComputer: false }] },
    }));
    fake.answers.set("access/get", accessState([]));
    const local = await start({}, signedIn().account);
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    const box = accountConnection(buildBox)!;
    // An old install's leftover entry: the relay lists it offline, so nothing is dialed for it.
    box.set(refused);
    await vi.advanceTimersByTimeAsync(1);
    expect(listed(buildBox)?.access).toEqual({ step: "needsCode", offline: true });
    expect(fake.dials).toHaveLength(0);

    // Listed online, but none of its routes answers with its key: still offline.
    online = true;
    fake.dialOutput = { lines: [], code: 4 };
    fake.appEvents.get("browser-window-focus")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.dials.map((d) => d.args[1])).toEqual(["--probe"]);
    expect(listed(buildBox)?.access).toEqual({ step: "needsCode", offline: true });

    // Once it answers, the dialog may ask. Its listener starting changes nothing in the list, so
    // the timer probes it again, with no focus change, and the prompt appears on its own.
    fake.dialOutput = { lines: [`{"route":"relay:${buildBox}"}`], code: 0 };
    fake.visible = true;
    await vi.advanceTimersByTimeAsync(15_021);
    fake.visible = false;
    expect(listed(buildBox)?.access).toEqual({ step: "needsCode" });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a new account computer's code is compared once, and one added by Allow is marked so no lists come from it", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const merged: unknown[] = [];
    fake.answers.set("access/merge", (params: object) => (merged.push(params), { result: params }));
    fake.answers.set("access/get", accessState([]));
    const local = await start(
      { localName: "macbook", accounts: [{ hostId: buildBox, name: "build-box", routes: [] }] },
      signedIn().account,
    );
    local.set(connected({ accountAccess: {} }));
    const box = accountConnection(buildBox)!;
    const pending = '{"status":"pending","request":"r1","code":"482913"}';
    const approved = `{"status":"approved","name":"build-box","routes":["10.0.0.5:7341"]}`;

    // A request that ends with no Allow leaves the typed code, and doesn't start another. The
    // probe answers first, then the compare, each with its own output.
    const runs = [
      { lines: [`{"route":"relay:${buildBox}"}`], code: 0 },
      { lines: [pending], code: 5 },
    ];
    fake.dialOutput = {
      get lines() {
        return (runs[0] ?? { lines: [] }).lines;
      },
      get code() {
        return (runs.length > 1 ? runs.shift()! : (runs[0] ?? { code: 0 })).code;
      },
    };
    box.set(refused);
    await vi.advanceTimersByTimeAsync(5);
    expect(listed(buildBox)?.access).toEqual({ step: "compare", code: "482913" });
    await vi.advanceTimersByTimeAsync(10);
    expect(listed(buildBox)?.access).toMatchObject({
      step: "needsCode",
      error: expect.stringContaining("Type the code"),
    });
    expect(merged).toEqual([]);
    const dials = fake.dials.length;
    box.set(refused);
    await vi.advanceTimersByTimeAsync(20);
    expect(fake.dials.filter((d) => d.args.includes("--compare"))).toHaveLength(1);
    expect(fake.dials.length).toBeLessThanOrEqual(dials + 1);

    // The user asks again: Allow marks the computer, then gets a session.
    fake.dialOutput = { lines: [pending], afterAllow: [approved], code: 0 };
    void fake.handlers.get("parallax:askAgain")!({}, `account:${buildBox}`);
    await vi.advanceTimersByTimeAsync(5);
    const allowed = fake.handlers.get("parallax:answerCompare")!({}, `account:${buildBox}`, true);
    await vi.advanceTimersByTimeAsync(30);
    await expect(allowed).resolves.toBeUndefined();
    expect(merged).toContainEqual({
      approvedClients: [],
      removedClients: [],
      approvedHosts: [],
      allowedHosts: [buildBox],
    });
    expect(box.retry).toHaveBeenCalled();
    expect(listed(buildBox)?.access).toBeUndefined();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("Remove takes a computer off the account and forgets it everywhere, unless the relay refuses", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let hosts = [{ hostId: buildBox, name: "box", online: true, thisComputer: false }];
    const calls: string[] = [];
    fake.answers.set("relay/hosts", () => ({ result: { hosts } }));
    fake.answers.set("access/get", accessState([]));
    fake.answers.set("host/settings/set", (params: unknown) => {
      calls.push(`set ${JSON.stringify(params)}`);
      return { result: {} };
    });
    fake.answers.set("access/forgetHost", (params: unknown) => {
      calls.push(`forget ${(params as { hostId: string }).hostId}`);
      return { result: {} };
    });
    let refuse = true;
    fake.answers.set("relay/remove", (params: unknown) => {
      if (refuse) return { error: { code: -32603, message: "the relay refused" } };
      calls.push(`remove ${(params as { hostId: string }).hostId}`);
      hosts = [];
      return { result: { hosts } };
    });
    const local = await start({}, signedIn().account);
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    const box = accountConnection(buildBox)!;
    box.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(0);
    const remove = () => fake.handlers.get("parallax:removeDevice")!({}, `account:${buildBox}`);

    // If the relay refuses, the user hears why, and nothing is forgotten.
    expect(await remove()).toBe("the relay refused");
    expect(box.disposed).toBe(false);
    expect(listed(buildBox)).toBeDefined();
    expect(calls).toEqual([]);

    refuse = false;
    calls.length = 0;
    expect(await remove()).toBeUndefined();
    expect(calls).toEqual([
      `remove ${buildBox}`,
      'set {"relay":false}',
      // The local plxd is the one left: the removed computer's connection is gone by now.
      `forget ${buildBox}`,
    ]);
    expect(box.disposed).toBe(true);
    expect(listed(buildBox)).toBeUndefined();
    const saved = JSON.parse(readFileSync(path.join(fake.userData, "settings.json"), "utf8"));
    expect(saved.accounts).toEqual([]);

    // Set up again, it's a new computer here.
    hosts = [{ hostId: buildBox, name: "box", online: true, thisComputer: false }];
    fake.handlers.get("parallax:discoverAccount")!();
    await vi.advanceTimersByTimeAsync(1);
    expect(listed(buildBox)).toBeDefined();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

type FakeLists = {
  approvedClients: string[];
  removedClients: string[];
  approvedHosts: string[];
  allowedHosts?: string[];
  hostRemovals?: Record<string, number>;
};
const odd = (count = 0) => count % 2 === 1;

/**
 * Connections that answer for real lists, by connection, as plxd keeps them (0115), with every call
 * that changes them in `calls`. One in `older` is a plxd from before the counts.
 */
function keepingLists(lists: Map<unknown, FakeLists>, older: unknown[] = []) {
  const calls: [unknown, string, unknown][] = [];
  const drop = (own: FakeLists, id: string) => {
    own.approvedHosts = own.approvedHosts.filter((h) => h !== id);
    own.allowedHosts = (own.allowedHosts ?? []).filter((h) => h !== id);
  };
  const answer = (c: unknown) => {
    const { hostRemovals, ...rest } = lists.get(c)!;
    return { result: { version: 1, ...rest, ...(!older.includes(c) && { hostRemovals }) } };
  };
  fake.answers.set("access/get", (params: { after?: number }, c: unknown) =>
    params.after === undefined ? answer(c) : new Promise(() => {}),
  );
  fake.answers.set("access/merge", (theirs: FakeLists, c: unknown) => {
    calls.push([c, "merge", theirs]);
    const own = lists.get(c)!;
    const counts = older.includes(c) ? {} : (own.hostRemovals ??= {});
    for (const [id, count] of Object.entries(older.includes(c) ? {} : (theirs.hostRemovals ?? {})))
      if (count > (counts[id] ?? 0)) {
        drop(own, id);
        counts[id] = count;
      }
    const still = (ids: string[] = []) =>
      ids.filter((id) => {
        if (older.includes(c)) return true;
        return !odd(counts[id]) && (theirs.hostRemovals?.[id] ?? 0) === (counts[id] ?? 0);
      });
    own.approvedHosts = [...new Set([...own.approvedHosts, ...still(theirs.approvedHosts)])];
    own.allowedHosts = [...new Set([...(own.allowedHosts ?? []), ...still(theirs.allowedHosts)])];
    return answer(c);
  });
  fake.answers.set("access/forgetHost", ({ hostId }: { hostId: string }, c: unknown) => {
    calls.push([c, "forget", hostId]);
    const own = lists.get(c)!;
    drop(own, hostId);
    const count = own.hostRemovals?.[hostId] ?? 0;
    own.hostRemovals = { ...own.hostRemovals, [hostId]: count + (odd(count) ? 2 : 1) };
    return answer(c);
  });
  return calls;
}

const laptop = "Lz3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
const current = { accountAccess: {}, hostRemovals: {} };

/** This computer with `studio` and `buildBox` on the account, all listing `laptop`. */
async function threeComputers(olderBox = false) {
  const local = await start(
    {
      accounts: [
        { hostId: studio, name: "studio", routes: [] },
        { hostId: buildBox, name: "box", routes: [] },
        { hostId: laptop, name: "laptop", routes: [] },
      ],
    },
    signedIn().account,
  );
  const [first, box] = [accountConnection(studio)!, accountConnection(buildBox)!];
  const all = ["self", studio, buildBox, laptop];
  const lists = new Map<unknown, FakeLists>(
    [local, first, box].map((c) => [
      c,
      { approvedClients: [], removedClients: [], approvedHosts: [...all] },
    ]),
  );
  const calls = keepingLists(lists, olderBox ? [box] : []);
  fake.answers.set("relay/id", (_p: unknown, c: unknown) => ({
    result: { hostId: c === local ? "self" : c === first ? studio : buildBox },
  }));
  fake.answers.set("relay/remove", () => ({ result: { hosts: [] } }));
  local.set(connected(current));
  first.set(connected(current));
  await vi.advanceTimersByTimeAsync(0);
  calls.length = 0;
  const remove = () => fake.handlers.get("parallax:removeDevice")!({}, `account:${laptop}`);
  return { local, first, box, lists, calls, remove };
}

test.each([false, true])(
  "a computer that was off during a removal is told of it, on an older plxd too (%s)",
  async (older) => {
    vi.useFakeTimers();
    fake.answers.clear();
    try {
      const { local, first, box, lists, calls, remove } = await threeComputers(older);
      expect(await remove()).toBeUndefined();
      // The rest take this computer's count, so nobody's is ahead.
      expect(calls.map(([c, what]) => [c, what])).toEqual([
        [local, "forget"],
        [first, "merge"],
      ]);
      expect(lists.get(first)!.hostRemovals).toEqual({ [laptop]: 1 });

      // The box was off, and still lists the laptop. It comes on.
      expect(lists.get(box)!.approvedHosts).toContain(laptop);
      box.set(connected(older ? { accountAccess: {} } : current));
      await vi.advanceTimersByTimeAsync(0);
      for (const c of [local, first, box])
        expect(lists.get(c)!.approvedHosts.toSorted()).toEqual(["self", studio, buildBox].sort());

      // It settles there: another sync asks an older plxd nothing more.
      calls.length = 0;
      box.set(connected(older ? { accountAccess: {} } : current));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([]);
    } finally {
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test("a removed computer set up again with its code is back on every computer", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, first, box, lists, remove } = await threeComputers();
    // The box counted a removal this computer never heard of.
    lists.get(box)!.hostRemovals = { [laptop]: 3 };
    lists.get(box)!.approvedHosts = [];
    box.set(connected(current));
    await vi.advanceTimersByTimeAsync(0);
    expect(await remove()).toBeUndefined();
    expect(lists.get(local)!.hostRemovals![laptop]).toBe(5);

    fake.answers.set("relay/hosts", {
      result: { hosts: [{ hostId: laptop, name: "laptop", online: true, thisComputer: false }] },
    });
    fake.handlers.get("parallax:discoverAccount")!();
    await vi.advanceTimersByTimeAsync(1);
    fake.dialOutput = { lines: ['{"name":"laptop","routes":[]}'], code: 0 };
    const entered = fake.handlers.get("parallax:enterSetupCode")!(
      {},
      `account:${laptop}`,
      "123456",
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(await entered).toBeUndefined();
    expect(lists.get(local)!.hostRemovals![laptop]).toBe(6);
    first.set(connected(current));
    await vi.advanceTimersByTimeAsync(0);
    for (const c of [local, first, box]) expect(lists.get(c)!.approvedHosts).toContain(laptop);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("revoking a lost laptop cuts off its key, its other sessions, and its computer, even if the relay refuses", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, first, lists, calls } = await threeComputers();
    let sessions = ["s1", "s2", "s3"].map((id) => ({ id, name: "laptop", createdAt: "" }));
    const order: string[] = [];
    fake.answers.set("remote/revoke", ({ id }: { id: string }) => {
      order.push(`revoke ${id}`);
      sessions = sessions.filter((s) => s.id !== id);
      lists.get(local)!.removedClients.push(`${id}-key`);
      return { result: { sessions, listening: true, pairing: false } };
    });
    fake.answers.set("remote/sessions", () => ({
      result: { sessions, listening: true, pairing: false },
    }));
    const removed: unknown[] = [];
    fake.answers.set("access/remove", (params: unknown, c: unknown) => {
      removed.push([c, params]);
      return { result: {} };
    });
    fake.answers.set("relay/remove", () => {
      order.push(odd(lists.get(first)!.hostRemovals?.[laptop]) ? "relay, cut off" : "relay first");
      return { error: { code: -32603, message: "the relay refused" } };
    });
    const revoke = (id: string, also?: object) =>
      fake.handlers.get("parallax:revokeDevice")!({}, id, also);

    // The device alone leaves the computer where it is.
    expect(await revoke("s3")).toMatchObject({ sessions: [{ id: "s1" }, { id: "s2" }] });
    expect(calls).toEqual([]);
    expect(lists.get(local)!.approvedHosts).toContain(laptop);

    removed.length = order.length = 0;
    expect(await revoke("s1", { computer: laptop, sessions: ["s2", "gone"] })).toEqual({
      sessions: [],
      listening: true,
      pairing: false,
      stillListed: "the relay refused",
    });
    expect(order).toEqual(["revoke s1", "revoke s2", "relay, cut off"]);
    expect(removed).toEqual([
      [first, { thumbprint: "s1-key" }],
      [first, { thumbprint: "s2-key" }],
    ]);
    for (const c of [local, first]) expect(lists.get(c)!.approvedHosts).not.toContain(laptop);
    expect(listed(laptop)).toBeUndefined();

    // Never this computer.
    fake.answers.set("relay/id", { result: { hostId: laptop } });
    expect(await revoke("s1", { computer: laptop })).toMatch(/computer you're on/);
    expect(await revoke("s1", { computer: "nonsense" })).toBe("invalid computer");
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("this computer can't remove itself", async () => {
  fake.answers.clear();
  try {
    let removed = false;
    fake.answers.set("relay/id", { result: { hostId: buildBox } });
    fake.answers.set("relay/remove", () => ((removed = true), { result: { hosts: [] } }));
    const local = await start({}, signedIn().account);
    local.set(connected({ accountAccess: {} }));
    const answer = await fake.handlers.get("parallax:removeRelayHost")!({}, buildBox);
    expect(answer).toMatch(/computer you're on/);
    expect(removed).toBe(false);
  } finally {
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer the relay marks removed stays off at its next start; nothing else turns it off", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const calls: string[] = [];
    const list = (result: object | { error: object }) =>
      fake.answers.set("relay/hosts", "error" in result ? result : { result });
    fake.answers.set("relay/id", { result: { hostId: buildBox } });
    fake.answers.set("access/get", accessState([]));
    fake.answers.set("host/settings/get", { result: { connect: false } });
    fake.answers.set("host/settings/set", (params: unknown) => {
      calls.push(`set ${JSON.stringify(params)}`);
      return { result: {} };
    });
    fake.answers.set("relay/register", () => (calls.push("register"), { result: {} }));
    const startWith = async (joinedRelay: object) => {
      calls.length = 0;
      const { account, signIn } = signedIn();
      const local = await start({ joinedRelay }, account);
      local.set(connected({ accountAccess: {} }));
      await vi.advanceTimersByTimeAsync(1);
      return signIn;
    };

    const joined = { hostId: buildBox, user: "user_1" };

    // Marked removed: it stays off until a sign-in.
    list({ hosts: [], removed: [buildBox] });
    const signIn = await startWith(joined);
    expect(calls).toEqual(['set {"relay":false}']);
    signIn();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.at(-1)).toBe("register");
    rmSync(fake.userData, { recursive: true, force: true });

    // A failed list, a list with no mark for it, and an older relay's list prove nothing either
    // way: no setting changes, and it doesn't put itself back on the account.
    list({ hosts: [], removed: [studio] });
    await startWith(joined);
    expect(calls).toEqual([]);
    rmSync(fake.userData, { recursive: true, force: true });
    list({ error: { code: -32000, message: "down", data: { kind: "relayUnreachable" } } });
    await startWith(joined);
    expect(calls).toEqual([]);
    rmSync(fake.userData, { recursive: true, force: true });
    list({ hosts: [] });
    await startWith(joined);
    expect(calls).toEqual([]);
    rmSync(fake.userData, { recursive: true, force: true });

    // On an older relay, a key or account that never joined registers.
    await startWith({ hostId: buildBox, user: "user_2" });
    expect(calls).toEqual(["register"]);
    rmSync(fake.userData, { recursive: true, force: true });
    await startWith({ hostId: studio, user: "user_1" });
    expect(calls).toEqual(["register"]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a joined key that isn't listed or marked waits for one click, with no setting changed", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const calls: string[] = [];
    let hosts: object[] = [];
    fake.answers.set("relay/id", { result: { hostId: buildBox } });
    fake.answers.set("relay/hosts", () => ({ result: { hosts, removed: [] } }));
    fake.answers.set("access/get", accessState([]));
    fake.answers.set("host/settings/get", { result: { connect: false } });
    fake.answers.set("host/settings/set", () => (calls.push("set"), { result: {} }));
    fake.answers.set("relay/register", () => {
      calls.push("register");
      hosts = [{ hostId: buildBox, name: "me", online: true, thisComputer: true }];
      return { result: {} };
    });
    const { account } = signedIn();
    const joinedRelay = { hostId: buildBox, user: "user_1" };
    const local = await start({ joinedRelay }, account);
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    const discover = fake.handlers.get("parallax:discoverAccount")!;
    await discover();
    await discover();
    expect(calls).toEqual([]);
    expect(fake.sent.get("parallax:connectNotice")).toBe("notListed");

    expect(await fake.handlers.get("parallax:registerRelay")!()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(["register"]);
    expect(fake.sent.get("parallax:connectNotice")).toBeNull();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("each read's relay usage reaches the windows when it changes, and an older relay's is nothing", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { account } = signedIn();
    fake.answers.set("access/get", accessState([]));
    const local = await start({}, account);
    local.set(connected({ accountAccess: {} }));
    const host = { hostId: buildBox, name: "box", online: true, thisComputer: false };
    const used = { ...host, usage: { bytes: 2, limit: 10, resetsAt: 1_000 } };
    fake.answers.set("relay/hosts", { result: { hosts: [host], removed: [] } });
    const discover = fake.handlers.get("parallax:discoverAccount")!;

    await discover();
    expect(fake.sent.get("parallax:relayUsage")).toBeUndefined();
    expect(await fake.handlers.get("parallax:relayUsage")!()).toEqual([]);

    fake.answers.set("relay/hosts", { result: { hosts: [used], removed: [] } });
    await discover();
    expect(fake.sent.get("parallax:relayUsage")).toEqual([used]);
    expect(await fake.handlers.get("parallax:relayUsage")!()).toEqual([used]);

    // An older read's answer that lands after a newer one's changes nothing.
    const spent = { ...host, usage: { bytes: 11, limit: 10, resetsAt: 1_000 } };
    let answerSlowly: (answer: object) => void = () => {};
    fake.answers.set("relay/hosts", () => new Promise((resolve) => (answerSlowly = resolve)));
    const slow = discover();
    await vi.advanceTimersByTimeAsync(1);
    const slowAnswer = answerSlowly;
    fake.answers.set("relay/hosts", { result: { hosts: [spent], removed: [] } });
    fake.visible = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fake.sent.get("parallax:relayUsage")).toEqual([spent]);
    slowAnswer({ result: { hosts: [used], removed: [] } });
    await slow;
    expect(fake.sent.get("parallax:relayUsage")).toEqual([spent]);
    expect(await fake.handlers.get("parallax:relayUsage")!()).toEqual([spent]);

    // Signed out, nothing stays.
    account.accessToken = async () => undefined as unknown as string;
    await discover();
    expect(fake.sent.get("parallax:relayUsage")).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("an outage says what's down and changes no setting; a list naming nothing keeps every computer", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const saved = { hostId: buildBox, name: "box", routes: ["192.168.1.20:7341"] };
    const { account } = signedIn();
    fake.answers.set("access/get", accessState([]));
    const local = await start({ accounts: [saved] }, account);
    fake.answers.set("relay/hosts", { result: { hosts: [], removed: [] } });
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    fake.answers.set("relay/hosts", {
      error: { code: -32000, message: "down", data: { kind: "relayUnreachable" } },
    });
    const box = fake.made.find((c) => c.options.account === "box")!;
    const file = path.join(fake.userData, "settings.json");
    const before = readFileSync(file, "utf8");
    const discover = fake.handlers.get("parallax:discoverAccount")!;

    // The relay is down, and two reads in a row say so.
    await discover();
    expect(fake.sent.get("parallax:connectNotice")).toBeUndefined();
    await discover();
    expect(fake.sent.get("parallax:connectNotice")).toBe("relay");
    expect(await fake.handlers.get("parallax:connectNotice")!()).toBe("relay");

    // Answering ends it, and an empty list, as from a relay that lost its data, drops nothing.
    fake.answers.set("relay/hosts", { result: { hosts: [], removed: [] } });
    await discover();
    expect(fake.sent.get("parallax:connectNotice")).toBeNull();
    expect(box.disposed).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(before);

    // With no network, a failed read is no outage.
    fake.online = false;
    fake.answers.set("relay/hosts", {
      error: { code: -32000, message: "down", data: { kind: "relayUnreachable" } },
    });
    await discover();
    await discover();
    expect(fake.sent.get("parallax:connectNotice")).toBeNull();
    fake.online = true;

    // Clerk is down: no token, and what's asked of it says so instead of asking to sign in.
    fake.clerkDown = true;
    account.accessToken = async () => undefined as unknown as string;
    await discover();
    await discover();
    expect(fake.sent.get("parallax:connectNotice")).toBe("clerk");
    expect(await fake.handlers.get("parallax:relayHosts")!()).toMatch(/can't reach Clerk/);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(box.disposed).toBe(false);
    fake.clerkDown = false;

    // Marked removed by the relay is the one thing that drops a computer. The timer's read notices
    // the mark alone, with `hosts` the same as before.
    account.accessToken = async () => relayToken;
    fake.answers.set("relay/hosts", { result: { hosts: [], removed: [] } });
    await discover();
    fake.visible = true;
    fake.answers.set("relay/hosts", { result: { hosts: [], removed: [buildBox] } });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(box.disposed).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).accounts).toEqual([]);
  } finally {
    fake.visible = false;
    vi.useRealTimers();
    fake.online = true;
    fake.clerkDown = false;
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("signing in as another account forgets the last one's computers, and the same account's stay", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const saved = { hostId: buildBox, name: "box", routes: ["192.168.1.20:7341"] };
    fake.answers.set("access/get", accessState([]));
    fake.answers.set("relay/hosts", { result: { hosts: [] } });
    const startAs = async (user: string) => {
      const { account, signIn } = signedIn();
      await start({ accounts: [saved], joinedRelay: { hostId: studio, user } }, account);
      return signIn;
    };
    const accounts = () =>
      JSON.parse(readFileSync(path.join(fake.userData, "settings.json"), "utf8")).accounts;

    (await startAs("user_1"))();
    await vi.advanceTimersByTimeAsync(1);
    expect(accounts()).toEqual([saved]);
    rmSync(fake.userData, { recursive: true, force: true });

    (await startAs("user_2"))();
    await vi.advanceTimersByTimeAsync(1);
    expect(accounts()).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer saved as removed by an older app finishes leaving the account", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let hosts = [{ hostId: buildBox, name: "box", online: false, thisComputer: false }];
    fake.answers.set("relay/hosts", () => ({ result: { hosts } }));
    fake.answers.set("access/get", accessState([]));
    fake.answers.set("access/forgetHost", { result: {} });
    fake.answers.set("relay/remove", () => ((hosts = []), { result: { hosts } }));
    const local = await start(
      { accounts: [{ hostId: buildBox, name: "box", routes: [], removed: true }] },
      signedIn().account,
    );
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(hosts).toEqual([]);
    expect(listed(buildBox)).toBeUndefined();
    const saved = JSON.parse(readFileSync(path.join(fake.userData, "settings.json"), "utf8"));
    expect(saved.accounts).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a web browser's request shows as one, and Allow says whether it's read-only (0108)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const pending = {
      id: "req-web",
      name: "Chrome on Windows",
      thumbprint: "key-web",
      code: "204817",
      expiresAt: "2026-11-23T00:10:00Z",
      hosted: true,
    };
    fake.answers.set("access/get", (params: { after?: number }) =>
      params.after === undefined
        ? {
            result: {
              version: 1,
              approvedClients: [],
              removedClients: [],
              approvedHosts: [],
              pending,
            },
          }
        : new Promise(() => {}),
    );
    const approved: unknown[] = [];
    fake.answers.set("access/approve", (params: unknown) => {
      approved.push(params);
      return { result: {} };
    });
    const local = await start({ localName: "macbook" });
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.sent.get("parallax:accessRequests")).toEqual([
      { id: "req-web", name: "Chrome on Windows", code: "204817", host: "macbook", hosted: true },
    ]);

    const answer = fake.handlers.get("parallax:answerAccess")!;
    // Unticked, it says so. With nothing said, plxd's default for a web browser stands: read-only.
    expect(await answer(null, "req-web", true, false)).toBeUndefined();
    expect(await answer(null, "req-web", true)).toBeUndefined();
    expect(approved).toEqual([{ request: "req-web", readOnly: false }, { request: "req-web" }]);
    expect(await answer(null, "req-web", true, "yes")).toBe("invalid request");
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a wait for new devices' requests that ran out is asked again in any language, and one that failed isn't", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    // How two waits end: the first ran out, in an app shown in German, and the second failed.
    const ends = [
      { code: -32800, message: "access/get hat nach 3600000 ms das Zeitlimit überschritten" },
      { code: -32603, message: "timed out" },
    ];
    let waits = 0;
    fake.answers.set("access/get", (params: { after?: number }) => {
      const error = params.after === undefined ? undefined : ends[waits++];
      return error ? { error } : accessState([])(params);
    });
    const local = await start({});
    local.set(connected({ accountAccess: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(waits).toBe(2);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a guest link's secret stays in main's memory until it's copied: no window, file, or log gets it (0108)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  fake.clipboard = undefined;
  const secret = ["not", "a", "real", "guest", "secret"].join("-");
  const fragment = `host-1.link-1.${secret}`;
  const link = {
    id: "link-1",
    threadId: "thread-1",
    createdAt: "2026-11-23T00:00:00Z",
    expiresAt: "2026-11-24T00:00:00Z",
    canSuggest: true,
  };
  // Everything main prints, to whichever console method.
  const printed: unknown[][] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args)),
  );
  try {
    const created: unknown[] = [];
    fake.answers.set("guest/create", (params: unknown) => {
      created.push(params);
      return { result: { link, fragment } };
    });
    const local = await start({});
    // The connection log, written as the running app writes it.
    const { startConnectionLog } = await import("./connectionLogFile");
    startConnectionLog(path.join(fake.userData, "logs"));
    local.set(connected({ guestLinks: {}, hostedClient: {} }));
    await vi.advanceTimersByTimeAsync(1);

    // A window can't ask plxd for a link itself, since the answer would hand it the secret.
    const request = fake.handlers.get("parallax:request")!;
    expect(await request(null, "local", "guest/create", { threadId: link.threadId })).toMatchObject(
      { error: { message: "unknown method: guest/create" } },
    );
    expect(created).toEqual([]);

    const share = fake.handlers.get("parallax:shareWithGuest")!;
    const copy = fake.handlers.get("parallax:copyGuestLink")!;
    const forget = fake.handlers.get("parallax:forgetGuestLink")!;
    // What the window gets back is the link without its secret.
    expect(await share(null, "local", link.threadId, true)).toEqual(link);
    expect(created).toEqual([{ threadId: link.threadId, canSuggest: true }]);
    expect(fake.clipboard).toBeUndefined();

    // Copy link is the secret's one way out, once.
    expect(await copy(null, link.id)).toBe(true);
    expect(fake.clipboard).toBe(`https://app.parallax.codes/g#${fragment}`);
    fake.clipboard = undefined;
    expect(await copy(null, link.id)).toBe(false);
    expect(fake.clipboard).toBeUndefined();

    // A dialog closed before Copy link drops it too.
    await share(null, "local", link.threadId, false);
    forget(null, link.id);
    expect(await copy(null, link.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);

    // Nothing main sent a window, wrote under its data folder, or printed holds the secret.
    expect(JSON.stringify([...fake.sent])).not.toContain(secret);
    const files = readdirSync(fake.userData, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
    expect(files).toContain(path.join(fake.userData, "settings.json"));
    for (const file of files) expect(readFileSync(file, "utf8"), file).not.toContain(secret);
    expect(JSON.stringify(printed)).not.toContain(secret);
  } finally {
    for (const spy of spies) spy.mockRestore();
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

// Devices on one account (0116).

const phone = "Ph0Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
const proof: AccountProof = { idToken: "id-token", device: "this-device", computer: "self" };
/**
 * A plxd that takes proofs, and what its lists say while no approval is required there. It leaves
 * out an empty list.
 */
const takesProofs = { accountAccess: {}, hostRemovals: {}, accountJoin: {} };
const open = { account: "user_1", requireApproval: false };

/** `plxd dial` answers each run by the flag it has, and one with none of them with nothing. */
function dialBy(runs: Record<string, { lines: string[]; afterAllow?: string[]; code: number }>) {
  const run = () => {
    const args = fake.dials.at(-1)!.args;
    return Object.entries(runs).find(([flag]) => args.includes(flag))?.[1];
  };
  fake.dialOutput = {
    get lines() {
      return run()?.lines ?? [];
    },
    get afterAllow() {
      return run()?.afterAllow;
    },
    get code() {
      return run()?.code ?? 0;
    },
  };
}
const answersProbe = { lines: [`{"route":"relay:${buildBox}"}`], code: 0 };

test.each<[string, object | undefined, boolean]>([
  ["requires no approval", open, true],
  ["requires approval", { ...open, requireApproval: true }, false],
  ["knows that computer was removed", { ...open, hostRemovals: { [buildBox]: 1 } }, false],
  ["can't say", undefined, false],
])(
  "a new computer gets this device's proof, or a sign-in to finish, only while this one requires no approval: it %s",
  async (_what, own, proves) => {
    vi.useFakeTimers();
    fake.answers.clear();
    try {
      const read = listsBy(() => own ?? open);
      // It fails, such as in a restart, once this app looks for a way to the new computer.
      fake.answers.set("access/get", (params: { after?: number }, c: unknown) =>
        own || !fake.dials.length
          ? read(params, c)
          : { error: { code: -32000, message: "plxd restarted" } },
      );
      dialBy({
        "--probe": answersProbe,
        "--sign-in": {
          lines: [proves ? approvedLine : pendingLine],
          code: 0,
          ...(!proves && { afterAllow: [] }),
        },
      });
      const local = await start(
        { localName: "macbook", accounts: [{ hostId: buildBox, name: "build-box", routes: [] }] },
        // It could still finish its sign-in too, which isn't offered where it wouldn't help.
        { ...signedIn().account, proof: () => proof, canFinish: () => !proves },
      );
      local.set(connected(takesProofs));
      const box = accountConnection(buildBox)!;
      box.set(refused);
      await vi.advanceTimersByTimeAsync(30);

      const [run, ...more] = signInRuns();
      expect(more).toEqual([]);
      expect(run!.args.includes("--proof")).toBe(proves);
      expect(run!.stdin.split("\n").filter(Boolean)).toEqual(
        proves ? [freshToken, JSON.stringify(proof)] : [freshToken],
      );
      if (!proves)
        return expect(listed(buildBox)?.access).toEqual({ step: "compare", code: "482913" });
      expect(listed(buildBox)?.access).toBeUndefined();
      expect(box.retry).toHaveBeenCalled();
      // Nobody clicked anything, so it's told.
      expect(fake.sent.get("parallax:devicesJoined")).toEqual([
        { id: `account:${buildBox}`, name: "build-box", host: "macbook" },
      ]);
    } finally {
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test.each([true, false])(
  "a sign-in that can still give a proof is finished before a new computer is asked, and refused, leaves its code (%s)",
  async (given) => {
    vi.useFakeTimers();
    fake.answers.clear();
    try {
      let ended = false;
      fake.answers.set(
        "access/get",
        listsBy(() => open),
      );
      dialBy({
        "--probe": answersProbe,
        "--sign-in": given
          ? { lines: [approvedLine], code: 0 }
          : { lines: [pendingLine], afterAllow: [], code: 0 },
      });
      const { account, finish } = signedIn();
      const local = await start(
        { accounts: [{ hostId: buildBox, name: "build-box", routes: [] }] },
        { ...account, canFinish: () => !ended, proof: () => (ended && given ? proof : undefined) },
      );
      local.set(connected(takesProofs));
      accountConnection(buildBox)!.set(refused);
      await vi.advanceTimersByTimeAsync(30);
      expect(listed(buildBox)?.access).toEqual({ step: "finishSignIn" });
      expect(signInRuns()).toEqual([]);

      ended = true;
      finish();
      await vi.advanceTimersByTimeAsync(30);
      expect(signInRuns()).toHaveLength(1);
      expect(listed(buildBox)?.access).toEqual(
        given ? undefined : { step: "compare", code: "482913" },
      );
    } finally {
      vi.useRealTimers();
      rmSync(fake.userData, { recursive: true, force: true });
    }
  },
);

test("the step left of the sign-in can be skipped for a code, and finished later joins the computer that shows it (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let ended = false;
    fake.answers.set(
      "access/get",
      listsBy(() => open),
    );
    const runs = {
      "--probe": answersProbe,
      "--sign-in": {
        lines: ['{"status":"pending","request":"r1","code":"482913","unanswered":["Old Mac"]}'],
        afterAllow: [],
        code: 0,
      },
    };
    dialBy(runs);
    const { account, finish } = signedIn();
    const local = await start(
      { accounts: [{ hostId: buildBox, name: "build-box", routes: [] }] },
      { ...account, canFinish: () => !ended, proof: () => (ended ? proof : undefined) },
    );
    local.set(connected(takesProofs));
    accountConnection(buildBox)!.set(refused);
    await vi.advanceTimersByTimeAsync(30);
    expect(listed(buildBox)?.access).toEqual({ step: "finishSignIn" });

    void fake.handlers.get("parallax:askAgain")!({}, `account:${buildBox}`);
    await vi.advanceTimersByTimeAsync(30);
    const waiting = { step: "compare", code: "482913", silent: ["Old Mac"] };
    expect(listed(buildBox)?.access).toEqual(waiting);
    expect(signInRuns().map((run) => run.args.includes("--proof"))).toEqual([false]);

    // Refused again, it goes on waiting with its code.
    finish();
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns()).toHaveLength(1);
    expect(listed(buildBox)?.access).toEqual(waiting);

    ended = true;
    dialBy({ ...runs, "--sign-in": { lines: [approvedLine], code: 0 } });
    finish();
    await vi.advanceTimersByTimeAsync(30);
    expect(signInRuns().map((run) => run.args.includes("--proof"))).toEqual([false, true]);
    expect(listed(buildBox)?.access).toBeUndefined();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("this computer's plxd hears once that the user signed out here, even one that was away (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let out = false;
    let told = 0;
    let busy = true;
    const { account, signOut } = signedIn();
    const app = { ...account, signedOut: () => out };
    fake.answers.set("access/signOut", () =>
      busy ? { error: { code: 1, message: "busy" } } : (told++, { result: {} }),
    );
    fake.answers.set("relay/register", { result: {} });
    const joinedRelay = { hostId: studio, user: "user_1" };
    const local = await start({ joinedRelay }, app);
    local.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    expect(told).toBe(0);

    local.set(offline);
    out = true;
    signOut();
    await vi.advanceTimersByTimeAsync(1);
    // It's back, but can't take it in, so it hears it again.
    local.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    busy = false;
    expect(told).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(told).toBe(1);
    for (let times = 0; times < 2; times++) {
      local.set(connected(takesProofs));
      await vi.advanceTimersByTimeAsync(1);
      signOut();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(told).toBe(1);
    const saved = JSON.parse(readFileSync(path.join(fake.userData, "settings.json"), "utf8"));
    expect(saved).toMatchObject({ joinedRelay: { ...joinedRelay, signedOut: true } });
    rmSync(fake.userData, { recursive: true, force: true });

    // Not again after a restart, unless it never heard it, and not where `plx connect` signed the
    // computer in and this app never did.
    for (const [settings, times] of [
      [saved as object, 1],
      [{}, 1],
      [{ joinedRelay }, 2],
    ] as const) {
      const again = await start(settings, app);
      again.set(connected(takesProofs));
      await vi.advanceTimersByTimeAsync(1);
      expect(told).toBe(times);
      rmSync(fake.userData, { recursive: true, force: true });
    }
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer that added this one with Allow alone hears once that this device, which it approves, runs on it (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let approvedClients = ["another-device"];
    const { account, finish } = signedIn();
    const { local, first } = await usingBoth(
      () => ({ ...open, requireApproval: true, approvedClients, allowedHosts: ["self"] }),
      { ...open, approvedHosts: [studio] },
      { ...account, proof: () => proof },
    );
    dialBy({ "--device-key": { lines: ['{"thumbprint":"this-device"}'], code: 0 } });
    fake.answers.set("relay/id", { result: { hostId: "self" } });
    const shown: unknown[] = [];
    fake.answers.set("access/merge", (params: { proof?: unknown }, c: unknown) => {
      if (c === first && params.proof) shown.push(params.proof);
      return { result: {} };
    });
    local.set(connected(takesProofs));
    first.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    expect(shown).toEqual([]);

    approvedClients = ["this-device"];
    for (let times = 0; times < 2; times++) {
      finish();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(shown).toEqual([proof]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/** A computer's relay key: the relay id that names it, and its signature of a challenge. */
function relayKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { crv, kty, x, y } = publicKey.export({ format: "jwk" });
  const id = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
  const signs = (challenge: string) => {
    const said = Buffer.from(`parallax-relay-id\n${challenge}`);
    const signature = sign("sha256", said, { key: privateKey, dsaEncoding: "ieee-p1363" });
    return { x, y, signature: signature.toString("base64url") };
  };
  return { id, signs };
}

test("a server this app's own ssh reaches is approved, one marked Allow alone too, and a removed one isn't (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const [server, other] = [relayKey(), relayKey()];
    const studio = server.id;
    const approvals: { approvedHosts: string[]; hostRemovals?: object }[] = [];
    fake.answers.set("access/merge", (params: { approvedHosts: string[] }) => {
      if (params.approvedHosts.length) approvals.push(params);
      return { result: params };
    });
    const local = await start(
      {
        hosts: [{ id: "ssh-1", name: "studio", destination: "me@studio" }],
        accounts: [{ hostId: studio, name: "studio", routes: [] }],
      },
      signedIn().account,
    );
    const ssh = fake.made.find((c) => c.options.destination === "me@studio")!;
    let signed = (challenge: string): object | undefined => server.signs(challenge);
    fake.answers.set("relay/id", ({ challenge }: { challenge: string }, c: unknown) => ({
      result: c === ssh ? { hostId: studio, signed: signed(challenge) } : { hostId: "self" },
    }));
    const says = (lists: object) =>
      fake.answers.set(
        "access/get",
        listsBy(() => lists),
      );
    const reconnect = async () => {
      approvals.length = 0;
      ssh.set(connected());
      await vi.advanceTimersByTimeAsync(0);
      return approvals;
    };

    says({ ...open, hostRemovals: { [studio]: 1 } });
    local.set(connected(takesProofs));
    expect(await reconnect()).toEqual([]);
    says(open);
    expect(await reconnect()).toMatchObject([{ approvedHosts: [studio] }]);
    // An approval alone doesn't lift that mark, so it's counted as set up again.
    says({ ...open, allowedHosts: [studio] });
    expect(await reconnect()).toMatchObject([
      { approvedHosts: [studio], hostRemovals: { [studio]: 2 } },
    ]);
    says({ ...open, approvedHosts: [studio] });
    expect(await reconnect()).toEqual([]);

    // It only counts signed with that computer's own key, for this very question.
    says(open);
    const earlier = server.signs("an earlier challenge");
    for (const bad of [() => undefined, (c: string) => other.signs(c), () => earlier]) {
      signed = bad;
      expect(await reconnect()).toEqual([]);
    }
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer nothing shows to be the user's says so until its code is typed, with it still in use (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const { local, first, second } = await usingBoth({}, { ...open, approvedHosts: [studio] });
    dialBy({ "--pair": { lines: ['{"name":"build-box","routes":[]}'], code: 0 } });
    const merged: unknown[] = [];
    fake.answers.set(
      "access/merge",
      (params: unknown) => (merged.push(params), { result: params }),
    );
    local.set(connected(takesProofs));
    first.set(connected(takesProofs));
    second.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    expect(listed(studio)?.addedWithAllow).toBeUndefined();
    expect(listed(buildBox)).toMatchObject({ addedWithAllow: true });

    merged.length = 0;
    const entered = fake.handlers.get("parallax:enterSetupCode")!(
      {},
      `account:${buildBox}`,
      "123456",
    );
    expect(listed(buildBox)?.access).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await entered).toBeUndefined();
    expect(listed(buildBox)?.access).toBeUndefined();
    expect(merged[0]).toMatchObject({ approvedHosts: [buildBox] });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

/** A device that joined, by the first letter of its key, and what tells of it. */
const joinedAt = (letter: string, name: string, computer?: string, hours = 48) => ({
  thumbprint: `${letter}l1Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA`,
  name,
  joinedAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
  ...(computer && { computer }),
});
const tells = ({ thumbprint, name }: { thumbprint: string; name: string }, host: string) => ({
  id: thumbprint,
  name,
  host,
});

/**
 * This computer, whose plxd's lists are `own`, with studio, which the user added, and build-box, each
 * with its own in `lists`. `heard` answers what the windows hear of who joined once some of them
 * changed, or undefined if nothing. What's removed at one goes from its lists, and `cut` has the
 * computers removed here.
 */
async function hearingOfJoined(own: object, lists: { studio: object; buildBox: object }) {
  const both = await usingBoth(
    (c) => (c === accountConnection(studio) ? lists.studio : lists.buildBox),
    own,
  );
  const { local, first, second, removed } = both;
  const cut: string[] = [];
  const change = (c: unknown, edit: (old: Partial<AccessState>) => object) => {
    if (c === local) return Object.assign(own, edit(own));
    const name = c === first ? "studio" : "buildBox";
    return (lists[name] = { ...lists[name], ...edit(lists[name]) });
  };
  fake.answers.set("access/remove", (params: { thumbprint: string }, c: unknown) => {
    removed.push([c === local, params]);
    const result = change(c, ({ joinedClients = [], removedClients = [] }) => ({
      joinedClients: joinedClients.filter((each) => each.thumbprint !== params.thumbprint),
      removedClients: [...removedClients, params.thumbprint],
    }));
    return { result };
  });
  fake.answers.set("access/forgetHost", ({ hostId }: { hostId: string }, c: unknown) => {
    if (c === local) cut.push(hostId);
    const result = change(c, ({ approvedHosts = [], joinedHosts = [], hostRemovals }) => ({
      approvedHosts: approvedHosts.filter((id) => id !== hostId),
      joinedHosts: joinedHosts.filter((id) => id !== hostId),
      hostRemovals: { ...hostRemovals, [hostId]: 1 },
    }));
    return { result };
  });
  fake.answers.set("relay/remove", () => ({ result: { hosts: [] } }));
  // Each computer's waiting `access/get`, which plxd answers on a change.
  const read = fake.answers.get("access/get") as (params: object, c: unknown) => unknown;
  const waiting = new Map<unknown, () => void>();
  fake.answers.set("access/get", (params: { after?: number }, c: unknown) =>
    params.after === undefined
      ? read(params, c)
      : new Promise((resolve) => waiting.set(c, () => resolve(read({}, c)))),
  );
  const heard = async (...changed: unknown[]) => {
    fake.sent.delete("parallax:devicesJoined");
    for (const c of changed) waiting.get(c)!();
    await vi.advanceTimersByTimeAsync(1);
    return fake.sent.get("parallax:devicesJoined");
  };
  const connect = () => {
    for (const each of [local, first, second]) each.set(connected(takesProofs));
    return heard();
  };
  const call = (channel: string, value?: unknown) =>
    fake.handlers.get(`parallax:${channel}`)!({}, value);
  const told = () => {
    const file = path.join(fake.userData, "settings.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as { joined?: { told: string[] } };
    return saved.joined?.told;
  };
  dialBy({ "--device-key": { lines: [JSON.stringify(joinedAt("D", "macbook"))], code: 0 } });
  fake.answers.set("relay/id", { result: { hostId: "self" } });
  return { ...both, cut, heard, connect, call, told };
}

test("a device that joined is told of until the user closes that, or removes its key and its computer (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const ipad = joinedAt("A", "Ryan's iPad");
    const mini = joinedAt("B", "Ryan's mini");
    const recent = joinedAt("C", "A phone", undefined, 1);
    const mine = joinedAt("D", "macbook", undefined, 1);
    const old = joinedAt("E", "Old laptop", laptop);
    const stranger = joinedAt("F", "Ryan's iPhone", studio);

    const own = { ...open, approvedHosts: [studio], joinedClients: [ipad] };
    const lists: { studio: object; buildBox: object } = {
      studio: { ...open, joinedClients: [mini, recent, mine] },
      buildBox: open,
    };
    const { local, removed, first, second, heard, connect, call, told } = await hearingOfJoined(
      own,
      lists,
    );

    // What was there at the first look isn't news, unless it had only just got in, and this app
    // never is.
    expect(await connect()).toEqual([tells(recent, "studio")]);
    expect(told()).toEqual([]);

    // Joined at studio, and its computer here, which says of the two that they're one. What this
    // computer says comes first, and the newest last.
    lists.studio = { ...open, joinedClients: [mini, recent, old] };
    expect(await heard(first)).toEqual([tells(recent, "studio"), tells(old, "studio")]);
    Object.assign(own, { joinedHosts: [laptop] });
    expect(await heard(local)).toEqual([
      { id: `account:${laptop}`, name: "", host: "macbook" },
      tells(recent, "studio"),
      tells(old, "studio"),
    ]);
    Object.assign(own, { joinedClients: [ipad, old] });
    const both = [tells(old, "studio"), tells(recent, "studio")];
    expect(await heard(local)).toEqual(both);

    // Nothing shows that build-box is the user's, so it could name any device. Only one this
    // computer doesn't know is told of, last, and nothing else it says counts.
    lists.buildBox = {
      ...open,
      joinedClients: [ipad, stranger],
      joinedHosts: [newBox],
      removedClients: [recent.thumbprint],
    };
    const all = [...both, tells(stranger, "build-box")];
    expect(await heard(second)).toEqual(all);

    // A window that opens later, or a restart, still hears of them, until the user closes it.
    expect(call("devicesJoined")).toEqual(all);
    expect(told()).toEqual([]);
    call("closeJoined", [recent.thumbprint]);
    expect(call("devicesJoined")).toEqual([all[0], all[2]]);
    expect(told()).toEqual([recent.thumbprint]);
    expect(await heard(first)).toBeUndefined();

    // Nor of the computer of a device that was there before.
    Object.assign(own, {
      joinedClients: [{ ...ipad, computer: phone }, old],
      joinedHosts: [laptop, phone],
    });
    expect(await heard(local)).toBeUndefined();

    // Remove takes only what this computer knows to belong to it.
    removed.length = 0;
    expect(await call("removeJoined", stranger.thumbprint)).toEqual({ unheard: [] });
    expect(removed).toContainEqual([true, { thumbprint: stranger.thumbprint }]);
    expect(listed(studio)).toBeDefined();
    expect(await call("removeJoined", old.thumbprint)).toEqual({ unheard: [] });
    expect(removed).toContainEqual([true, { thumbprint: old.thumbprint }]);
    expect(removed).toContainEqual([false, { thumbprint: old.thumbprint }]);
    expect(listed(laptop)).toBeUndefined();
    expect(call("devicesJoined")).toEqual([]);

    // This computer's own app under another key would take this computer with it.
    const here = joinedAt("H", "macbook", "self");
    Object.assign(own, { joinedClients: [here], joinedHosts: [] });
    expect(await heard(local)).toEqual([tells(here, "macbook")]);
    removed.length = 0;
    expect(await call("removeJoined", here.thumbprint)).toContain("the computer you're on");
    expect(removed).toEqual([]);

    // On another account, none of the last one's is told of.
    Object.assign(own, { account: "user_2", joinedClients: [] });
    expect(await heard(local)).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a joined device is told of while it has access, whatever a computer that joined by itself says (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const stranger = joinedAt("F", "Ryan's iPhone");
    const { thumbprint } = stranger;
    const known = joinedAt("K", "Ryan's iPad");
    const own: object = {
      ...open,
      approvedClients: ["Gl1Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA"],
      approvedHosts: [studio, newBox],
      joinedHosts: [buildBox, laptop],
      joinedClients: [known],
    };
    // It has the device there from the start, as if that were nothing new.
    const lists: { studio: object; buildBox: object } = {
      studio: open,
      buildBox: { ...open, joinedClients: [stranger], joinedHosts: [phone] },
    };
    const { local, first, second, heard, connect, call, told } = await hearingOfJoined(own, lists);
    expect(await connect()).toBeUndefined();
    lists.studio = { ...open, joinedClients: [stranger] };
    const notice = tells(stranger, "studio");
    expect(await heard(first)).toEqual([notice]);

    // It says the device was removed, and itself, and names as many as it likes. It can't name what
    // this computer knows, which Remove would then take.
    const madeUp = Array.from({ length: 500 }, (_, n) =>
      joinedAt(String.fromCharCode(0x41 + (n % 26)) + String(n).padStart(3, "0"), "made up"),
    ).map((each) => ({ ...each, thumbprint: each.thumbprint.slice(0, 43) }));
    const approved = "Gl1Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
    const named = [known.thumbprint, approved, newBox, laptop, buildBox];
    lists.buildBox = {
      ...open,
      joinedClients: [...named.map((id) => ({ ...stranger, thumbprint: id })), ...madeUp],
      removedClients: [thumbprint],
      hostRemovals: { [thumbprint]: 1, [buildBox]: 1 },
    };
    const shown = (await heard(second)) as JoinedDevice[];
    expect(shown[0]).toEqual(notice);
    expect(shown).toHaveLength(21);
    expect(shown.slice(1).every(({ name }) => name === "made up")).toBe(true);
    call(
      "closeJoined",
      shown.slice(1).map(({ id }) => id),
    );
    expect(told()).toHaveLength(20);

    // Nor does it end with its computer's removal, or on another computer's word. Once it's removed
    // here, it says who still lets it in.
    lists.buildBox = { ...open, removedClients: [thumbprint] };
    Object.assign(own, { hostRemovals: { [thumbprint]: 1 } });
    lists.studio = open;
    expect(await heard(local, first, second)).toBeUndefined();
    lists.studio = { ...open, joinedClients: [stranger] };
    expect(await heard(first)).toBeUndefined();
    Object.assign(own, { hostRemovals: {}, removedClients: [thumbprint] });
    const still = { ...notice, still: ["studio"] };
    expect(await heard(local)).toEqual([still]);
    lists.studio = { ...open, removedClients: [thumbprint] };
    expect(await heard(first)).toEqual([]);
    expect(told()).not.toContain(thumbprint);
    lists.studio = { ...open, joinedClients: [stranger] };
    expect(await heard(first)).toEqual([still]);

    // So with a computer.
    const computer = { id: `account:${phone}`, name: "", host: "studio" };
    lists.studio = { ...open, joinedClients: [stranger], joinedHosts: [phone] };
    expect(await heard(first)).toEqual([still, computer]);
    lists.studio = { ...open, joinedClients: [stranger] };
    lists.buildBox = { ...open, hostRemovals: { [phone]: 1 } };
    expect(await heard(first, second)).toBeUndefined();
    Object.assign(own, { hostRemovals: { [phone]: 1 } });
    expect(await heard(local)).toEqual([still]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a device whose key is also a computer's is told of, and Remove takes both (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const shared = { ...joinedAt("S", "A phone", undefined, 1), thumbprint: buildBox };
    const own: object = { ...open, approvedHosts: [studio], joinedClients: [shared] };
    const lists: { studio: object; buildBox: object } = { studio: open, buildBox: open };
    const { local, removed, cut, first, second, heard, connect, call } = await hearingOfJoined(
      own,
      lists,
    );
    let relay: object = { error: { code: -32000, message: "The relay answered 500." } };
    fake.answers.set("relay/remove", () => relay);

    // It has the account's name for that key, whoever tells of it.
    const device = { id: buildBox, name: "build-box", host: "macbook" };
    expect(await connect()).toEqual([device]);
    call("closeJoined", [buildBox]);
    lists.studio = { ...open, joinedClients: [{ ...shared, thumbprint: newBox }] };
    expect(await heard(first)).toEqual([{ id: newBox, name: "A phone", host: "studio" }]);
    call("closeJoined", [newBox]);

    // As a computer it's told of apart from that. The device goes too, wherever it's let in.
    const computer = { id: `account:${buildBox}`, name: "build-box", host: "macbook" };
    Object.assign(own, { joinedClients: [], joinedHosts: [buildBox] });
    expect(await heard(local)).toEqual([computer]);
    lists.studio = { ...open, joinedClients: [shared] };
    second.set(offline);
    const both = [
      [true, { thumbprint: buildBox }],
      [false, { thumbprint: buildBox }],
    ];
    // Where only half of it went, it says so and stays, and trying again takes the rest.
    expect(await call("removeJoined", computer.id)).toBe("The relay answered 500.");
    expect(removed).toEqual(both);
    expect(cut).toEqual([buildBox]);
    lists.studio = { ...open, approvedHosts: [buildBox] };
    await heard(local, first);
    expect(call("devicesJoined")).toEqual([computer]);
    relay = { result: { hosts: [] } };
    expect(await call("removeJoined", computer.id)).toEqual({ unheard: [] });
    expect(cut).toEqual([buildBox, buildBox]);
    expect(call("devicesJoined")).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("removing a joined device takes the computer with its key off the account, and a computer alone keeps its key for its agents (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const shared = { ...joinedAt("S", "A phone", undefined, 1), thumbprint: buildBox };
    const own: object = { ...open, joinedClients: [shared], joinedHosts: [studio] };
    const lists = { studio: open, buildBox: open };
    const { local, removed, heard, connect, call } = await hearingOfJoined(own, lists);
    let relay: object = { error: { code: -32000, message: "The relay answered 500." } };
    const left: unknown[] = [];
    fake.answers.set("relay/remove", ({ hostId }: { hostId: string }) => {
      left.push(hostId);
      return relay;
    });
    await connect();
    for (const why of ["The relay answered 500.", { unheard: [] }]) {
      expect(await call("removeJoined", buildBox)).toEqual(why);
      expect(removed).toContainEqual([true, { thumbprint: buildBox }]);
      expect(listed(buildBox)).toBeUndefined();
      await heard(local);
      expect((call("devicesJoined") as unknown[]).length).toBe(typeof why === "string" ? 1 : 0);
      relay = { result: { hosts: [] } };
    }
    expect(left).toEqual([buildBox, buildBox]);

    // Set up again after this, its agents may work here again, which a removed key never can.
    Object.assign(own, { joinedHosts: [studio, laptop] });
    expect(await heard(local)).toHaveLength(1);
    removed.length = 0;
    expect(await call("removeJoined", `account:${laptop}`)).toEqual({ unheard: [] });
    expect(removed).toEqual([]);
    expect(call("devicesJoined")).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a removed device is told of until each computer that let it in heard of that (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const device = joinedAt("L", "A phone", undefined, 1);
    const { thumbprint } = device;
    const inside = { ...open, joinedClients: [device] };
    const own: object = { ...inside, approvedHosts: [studio, buildBox] };
    const lists: { studio: object; buildBox: object } = { studio: inside, buildBox: inside };
    const { local, first, second, removed, heard, connect, call, told } = await hearingOfJoined(
      own,
      lists,
    );
    const notice = tells(device, "macbook");
    expect(await connect()).toEqual([notice]);

    // Studio is offline, and build-box refuses.
    first.set(offline);
    const remove = fake.answers.get("access/remove") as (params: object, c: unknown) => unknown;
    fake.answers.set("access/remove", (params: object, c: unknown) =>
      c === second ? { error: { code: -32000, message: "The disk is full." } } : remove(params, c),
    );
    expect(await call("removeJoined", thumbprint)).toEqual({ unheard: [] });
    expect(removed).toEqual([[true, { thumbprint }]]);
    expect(call("devicesJoined")).toEqual([{ ...notice, still: ["studio", "build-box"] }]);
    // It isn't done for good with that, so an app started anew tells of it too.
    expect(told()).not.toContain(thumbprint);
    expect(await heard(local)).toBeUndefined();

    // Build-box heard of it from another computer. Studio is back, and hasn't, even with the user's
    // Allow there meanwhile.
    lists.buildBox = { ...open, removedClients: [thumbprint] };
    expect(await heard(second)).toEqual([{ ...notice, still: ["studio"] }]);
    first.set(connected(takesProofs));
    expect(await heard()).toBeUndefined();
    lists.studio = { ...open, approvedClients: [thumbprint] };
    expect(await heard(first)).toBeUndefined();
    lists.studio = { ...open, removedClients: [thumbprint] };
    expect(await heard(first)).toEqual([]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer that didn't say it heard of a removal is named after Remove, and told of once it lists the device (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const device = joinedAt("L", "A phone", undefined, 1);
    const { thumbprint } = device;
    const inside = { ...open, joinedClients: [device] };
    const own: object = { ...inside, approvedHosts: [studio, buildBox] };
    const lists: { studio: object; buildBox: object } = { studio: inside, buildBox: open };
    const { local, first, second, heard, call, told } = await hearingOfJoined(own, lists);

    // The app just started, and studio is off.
    local.set(connected(takesProofs));
    second.set(connected(takesProofs));
    first.set(offline);
    const notice = tells(device, "macbook");
    expect(await heard()).toEqual([notice]);
    expect(await call("removeJoined", thumbprint)).toEqual({ unheard: ["studio"] });
    expect(call("devicesJoined")).toEqual([]);
    expect(told()).toContain(thumbprint);

    // Back on, it lets the device in until it hears of that, whichever way that got in there. The
    // user can close what says so, until the app starts anew.
    const still = { ...tells(device, "studio"), still: ["studio"] };
    first.set(connected(takesProofs));
    expect(await heard()).toEqual([still]);
    lists.studio = { ...open, removedClients: [thumbprint] };
    expect(await heard(first)).toEqual([]);
    lists.studio = { ...open, approvedClients: [thumbprint] };
    expect(await heard(first)).toEqual([{ ...still, name: "" }]);
    call("closeJoined", [thumbprint]);
    expect(call("devicesJoined")).toEqual([]);
    lists.studio = inside;
    expect(await heard(first)).toBeUndefined();

    // Build-box is told, but has an older Parallax and refuses. It's named too, while on.
    const other = joinedAt("O", "A tablet", undefined, 1);
    Object.assign(own, { joinedClients: [other] });
    lists.studio = open;
    lists.buildBox = { account: "user_1", approvedClients: [other.thumbprint] };
    const remove = fake.answers.get("access/remove") as (params: object, c: unknown) => unknown;
    fake.answers.set("access/remove", (params: object, c: unknown) =>
      c === second ? { error: { code: -32000, message: "The disk is full." } } : remove(params, c),
    );
    expect(await heard(local, first, second)).toEqual([tells(other, "macbook")]);
    expect(await call("removeJoined", other.thumbprint)).toEqual({ unheard: ["build-box"] });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer that doesn't say who it lets in isn't counted as having confirmed a removal (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const device = joinedAt("L", "A phone", undefined, 1);
    const own: object = { ...open, joinedClients: [device] };
    const { second, connect, call } = await hearingOfJoined(own, { studio: open, buildBox: open });
    await connect();
    const read = fake.answers.get("access/get") as (params: object, c: unknown) => unknown;
    fake.answers.set("access/get", (params: { after?: number }, c: unknown) =>
      c === second ? { error: { code: -32000, message: "It can't read them." } } : read(params, c),
    );
    expect(await call("removeJoined", device.thumbprint)).toEqual({ unheard: ["build-box"] });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a removed computer is told of until each that let it in heard of that, or it's set up again (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const own: object = { ...open, approvedHosts: [studio] };
    const lists: { studio: object; buildBox: object } = {
      studio: open,
      buildBox: open,
    };
    const { local, first, second, removed, heard, connect, call } = await hearingOfJoined(
      own,
      lists,
    );
    await connect();
    const both = [laptop, phone].map((id) => ({ id: `account:${id}`, name: "", host: "macbook" }));
    Object.assign(own, { joinedHosts: [laptop, phone] });
    lists.studio = { ...open, joinedHosts: [laptop, phone] };
    expect(await heard(local, first)).toEqual(both);
    // Nothing shows that build-box is the user's. It has a device with the key of one of them.
    const shared = { ...joinedAt("P", "A phone"), thumbprint: phone };
    lists.buildBox = { ...open, joinedClients: [shared] };
    expect(await heard(second)).toBeUndefined();
    first.set(offline);
    for (const { id } of both) expect(await call("removeJoined", id)).toEqual({ unheard: [] });
    // That device is told of now, and Remove takes it.
    const waits = both.map((each) => ({ ...each, still: ["studio"] }));
    const device = { id: phone, name: "A phone", host: "build-box" };
    expect(call("devicesJoined")).toEqual([...waits, device]);
    expect(removed).toEqual([]);
    expect(await call("removeJoined", phone)).toEqual({ unheard: ["studio"] });
    expect(removed).toContainEqual([false, { thumbprint: phone }]);
    expect(call("devicesJoined")).toEqual(waits);

    // The user sets one of them up again, and removes studio itself.
    Object.assign(own, { approvedHosts: [studio, laptop], hostRemovals: { [phone]: 1 } });
    expect(await heard(local)).toEqual([waits[1]]);
    expect(await call("removeDevice", `account:${studio}`)).toBeUndefined();
    expect(call("devicesJoined")).toEqual([]);

    // Nor is one told of that was set up again at build-box since, or build-box itself.
    Object.assign(own, { hostRemovals: { [phone]: 1, [buildBox]: 1 } });
    lists.buildBox = { ...open, approvedHosts: [phone, buildBox], hostRemovals: { [phone]: 2 } };
    expect(await heard(local, second)).toBeUndefined();
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("a computer has at most 20 devices told of, however often its list changes, and none once the user removes it (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const own: object = { ...open, approvedHosts: [studio], joinedHosts: [buildBox] };
    const lists: { studio: object; buildBox: object } = { studio: open, buildBox: open };
    const { local, first, second, heard, connect, call } = await hearingOfJoined(own, lists);
    await connect();
    const named = (n: number) => ({
      ...joinedAt("M", `device ${n}`),
      thumbprint: String(n).padStart(43, "0"),
    });
    for (let round = 0; round < 10; round++) {
      lists.buildBox = {
        ...open,
        joinedClients: Array.from({ length: 20 }, (_, n) => named(20 * round + n)),
      };
      await heard(second);
    }
    const told = () => (call("devicesJoined") as JoinedDevice[]).map(({ name }) => name);
    expect(told()).toHaveLength(20);
    // This computer names only what's in, so all of that is told of.
    Object.assign(own, { joinedClients: Array.from({ length: 21 }, (_, n) => named(1000 + n)) });
    await heard(local);
    expect(told()).toHaveLength(41);
    expect(told()[0]).toBe("device 1000");
    call(
      "closeJoined",
      Array.from({ length: 21 }, (_, n) => named(1000 + n).thumbprint),
    );

    // One that another computer lists too stays.
    lists.studio = { ...open, joinedClients: [named(3)] };
    await heard(first);
    expect(await call("removeDevice", `account:${buildBox}`)).toBeUndefined();
    expect(told()).toEqual(["device 3"]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("while this computer's plxd is away, no computer's word makes news of a device it knows (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    const [ipad, mini] = [joinedAt("A", "Ryan's iPad"), joinedAt("B", "Ryan's mini")];
    const stranger = joinedAt("F", "Ryan's iPhone", undefined, 1);
    const own = {
      ...open,
      approvedClients: [mini.thumbprint],
      approvedHosts: [studio],
      joinedClients: [ipad],
      joinedHosts: [buildBox],
    };
    const recent = [ipad, mini].map((each) => ({
      ...each,
      joinedAt: joinedAt("A", "", undefined, 1).joinedAt,
    }));
    const lists: { studio: object; buildBox: object } = {
      studio: open,
      buildBox: { ...open, joinedClients: [...recent, stranger] },
    };
    const { local, second, heard } = await hearingOfJoined(own, lists);
    // At the app's start, before it said anything, and once it's gone again.
    second.set(connected(takesProofs));
    expect(await heard()).toBeUndefined();
    local.set(connected(takesProofs));
    expect(await heard()).toEqual([tells(stranger, "build-box")]);
    local.set(offline);
    lists.buildBox = { ...open, joinedClients: [stranger, ...recent, joinedAt("G", "new")] };
    expect(await heard(second)).toEqual([
      tells(stranger, "build-box"),
      tells(joinedAt("G", "new"), "build-box"),
    ]);
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});

test("what joined by itself is copied nowhere, this computer's id included where this device only joined (0116)", async () => {
  vi.useFakeTimers();
  fake.answers.clear();
  try {
    let theirs: object = { ...open, joinedClients: [{ thumbprint: "this-device", name: "mac" }] };
    const { local, first } = await usingBoth(() => theirs, {
      ...open,
      approvedClients: ["k1"],
      approvedHosts: [studio],
      joinedHosts: [laptop],
      joinedClients: [{ thumbprint: phone, name: "phone" }],
    });
    dialBy({ "--device-key": { lines: ['{"thumbprint":"this-device"}'], code: 0 } });
    fake.answers.set("relay/id", { result: { hostId: "self" } });
    const merged: unknown[] = [];
    fake.answers.set("access/merge", (params: unknown, c: unknown) => {
      if (c === first) merged.push(params);
      return { result: {} };
    });
    local.set(connected(takesProofs));
    first.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    const lists = { approvedClients: ["k1"], removedClients: [], requireApproval: false };
    expect(merged.at(-1)).toEqual({ ...lists, approvedHosts: [studio] });

    // Allowed there by a person, it speaks for this computer again.
    theirs = { ...open, approvedClients: ["this-device"] };
    first.set(offline);
    first.set(connected(takesProofs));
    await vi.advanceTimersByTimeAsync(1);
    expect(merged.at(-1)).toMatchObject({ approvedHosts: [studio, "self"].sort() });
  } finally {
    vi.useRealTimers();
    rmSync(fake.userData, { recursive: true, force: true });
  }
});
