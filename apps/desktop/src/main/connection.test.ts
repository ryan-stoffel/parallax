import { spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { PROTOCOL_VERSION } from "../protocol/generated/protocol";
import { UPDATE_NOTICE_MS } from "../protocol/updateNotice";
import type {
  ConnectionError,
  ConnectionState,
  SubscriptionMessage,
  TerminalMessage,
  WatchMessage,
} from "../preload/bridge";
import { ConnectPause } from "../protocol/connectPause";
import { RelayRest } from "./accountHosts";
import { backoffMs, Connection, exitError, sshCommand, type ConnectionOptions } from "./connection";

type Message = Record<string, unknown> & {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
};

// Real wire messages from parallax-protocol's samples.
const sample = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../crates/parallax-protocol/samples/v1/${name}`, import.meta.url),
      "utf8",
    ),
  ) as Message[];
const initialized = sample("handshake.json")[1]!["result"] as Record<string, unknown>;
const incompatible = sample("handshake-incompatible.json")[1]!["error"];
const resyncRequired = sample("resync.json")[1]!["error"];

/** A `plxd attach` child whose stdio is driven synchronously by the test. */
class FakeChild extends EventEmitter {
  sent: Message[] = [];
  stdin = Object.assign(new EventEmitter(), {
    write: (line: string) => this.sent.push(JSON.parse(line) as Message),
  });
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn(() => true);

  /** Sends lines from plxd, all in one chunk. */
  reply(...messages: object[]) {
    const lines = messages.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    this.stdout.emit("data", Buffer.from(lines.join("")));
  }
  request(method: string) {
    return this.sent.findLast((message) => message.method === method)!;
  }
  handshake(logId = "log-1", startId?: string) {
    this.reply({ id: this.request("initialize").id, result: { ...initialized, logId, startId } });
  }
}

let children: FakeChild[];
/** Each spawn's program and arguments. */
let spawned: string[][];
let states: ConnectionState[];
let located: string | undefined;
const child = () => children.at(-1)!;
const state = () => states.at(-1);

function connect(destination?: string, replaceDaemon?: ConnectionOptions["replaceDaemon"]) {
  const connection = new Connection({
    command: () =>
      destination
        ? sshCommand(destination)
        : located === undefined
          ? undefined
          : [located, "attach"],
    ...(destination !== undefined && { destination }),
    clientVersion: "0.0.1",
    ...(replaceDaemon && { replaceDaemon }),
    onState: (next) => states.push(next),
    spawn: (file, args) => {
      spawned.push([file, ...args]);
      children.push(new FakeChild());
      return child() as unknown as ChildProcessWithoutNullStreams;
    },
  });
  connection.start();
  return connection;
}

beforeEach(() => {
  vi.useFakeTimers();
  children = [];
  spawned = [];
  states = [];
  located = "/bin/plxd";
});
afterEach(() => {
  vi.useRealTimers();
});

test.each([
  ["whole", ["plxd dial: connected over 10.0.0.2:7341\n"]],
  ["with the prefix apart", ["plxd dial: ", "connected over 10.0.0.2:7341\n"]],
  ["with the newline apart", ["plxd dial: connected over 10.0.0.2:7341", "\n"]],
  ["cut inside the route", ["plxd dial: connected over 10.0", ".0.2:7341\n"]],
  ["after another line", ["plxd dial: starting\nplxd dial: connected over 10.0.0.2:7341\n"]],
])("hears the route plxd dial connected over, %s, once", (_name, chunks) => {
  const heard: string[] = [];
  new Connection({
    command: () => ["/bin/plxd", "dial"],
    clientVersion: "0.0.1",
    onState: () => {},
    onRoute: (route) => heard.push(route),
    spawn: () => {
      children.push(new FakeChild());
      return child() as unknown as ChildProcessWithoutNullStreams;
    },
  }).start();
  for (const chunk of chunks) child().stderr.emit("data", Buffer.from(chunk));
  child().stderr.emit("data", Buffer.from("plxd dial: something later\n"));
  expect(heard).toEqual(["10.0.0.2:7341"]);
});

test("takes no route from a line that only mentions one", () => {
  const heard: string[] = [];
  new Connection({
    command: () => ["/bin/plxd", "dial"],
    clientVersion: "0.0.1",
    onState: () => {},
    onRoute: (route) => heard.push(route),
    spawn: () => {
      children.push(new FakeChild());
      return child() as unknown as ChildProcessWithoutNullStreams;
    },
  }).start();
  child().stderr.emit("data", Buffer.from("a shell said connected over 10.0.0.9\n"));
  expect(heard).toEqual([]);
});

test("hears each way a session's messages go, once, and none from half a line", () => {
  const heard: (string | undefined)[] = [];
  const start = () =>
    new Connection({
      command: () => ["/bin/plxd", "dial"],
      clientVersion: "0.0.1",
      onState: () => {},
      onCarried: (carried) => heard.push(carried),
      spawn: () => {
        children.push(new FakeChild());
        return child() as unknown as ChildProcessWithoutNullStreams;
      },
    }).start();
  start();
  const say = (text: string) => child().stderr.emit("data", Buffer.from(text));
  say("plxd dial: connected over relay:abc\n");
  say("plxd dial: carried over u");
  expect(heard).toEqual([]);
  say("dp\n");
  // It says the same way again once it knows why there's no direct one.
  say("plxd dial: carried over udp (sameNetwork)\n");
  say("plxd dial: carried over relay (sameNetwork)\nplxd dial: carried over direct\n");
  say("plxd dial: carried over relay\n");
  expect(heard).toEqual(["udp", "direct", undefined]);
});

test.each([false, true])(
  "replaces the old daemon before publishing its handshake (incompatible: %s)",
  async (mismatch) => {
    let replaced!: (value: boolean) => void;
    const replaceDaemon = vi.fn(() => new Promise<boolean>((resolve) => (replaced = resolve)));
    const connection = connect(undefined, replaceDaemon);
    const old = child();
    connection.watch({ shell: true }, () => {});
    old.reply({
      id: old.request("initialize").id,
      ...(mismatch ? { error: incompatible } : { result: { ...initialized, plxd: "old" } }),
    });
    expect(replaceDaemon).toHaveBeenCalledOnce();
    expect(state()?.status).toBe("connecting");
    expect(old.sent.map((message) => message.method)).toEqual(["initialize"]);
    expect(await connection.request("host/health", {})).toHaveProperty("error");
    // serve exits during replacement. Do not reconnect until its service operation finishes.
    old.emit("close", 0, null);
    await vi.advanceTimersByTimeAsync(2000);
    expect(children).toHaveLength(1);
    replaced(true);
    await Promise.resolve();
    expect(children).toHaveLength(2);
    expect(states.some((next) => next.status === "connected")).toBe(false);
    child().handshake();
    replaced(false);
    await Promise.resolve();
    expect(state()?.status).toBe("connected");
    expect(child().request("orchestration/subscribeShell")).toBeDefined();
    connection.dispose();
  },
);

test("a failed local upgrade exposes its error and keeps retrying", async () => {
  let fails = true;
  const connection = connect(undefined, async () => {
    if (fails) throw new Error("service restart failed");
    return false;
  });
  child().handshake();
  await Promise.resolve();
  expect(state()).toMatchObject({
    status: "failed",
    retrying: true,
    error: { message: "Couldn't update the bundled local plxd: service restart failed" },
  });
  fails = false;
  await vi.advanceTimersByTimeAsync(1000);
  expect(children).toHaveLength(2);
  child().handshake();
  await Promise.resolve();
  expect(state()?.status).toBe("connected");
  connection.dispose();
});

test("the local upgrade asks a compatible plxd for its running agents", async () => {
  let agents: (() => Promise<number | undefined>) | undefined;
  const connection = connect(undefined, async (_version, runningAgents) => {
    agents = runningAgents;
    return false;
  });
  child().handshake();
  const asked = agents!();
  child().reply({
    id: child().request("host/health").id,
    result: { uptimeSeconds: 1, store: "ok", runningAgents: 2 },
  });
  expect(await asked).toBe(2);
  connection.dispose();
  // An incompatible one can't be asked.
  const old = connect(undefined, async (_version, runningAgents) => {
    agents = runningAgents;
    return false;
  });
  child().reply({ id: child().request("initialize").id, error: incompatible });
  expect(agents).toBeUndefined();
  old.dispose();
});

test("logs each disconnect's reason, route, relay close, and downtime", () => {
  const lines: string[] = [];
  let dialed: Record<string, string> | undefined;
  const connection = new Connection({
    command: () => ["/bin/plxd", "dial"],
    account: "mini",
    clientVersion: "0.0.1",
    onState: (next) => states.push(next),
    writeLog: (line) => lines.push(line.slice(25)),
    spawn: (_file, _args, env) => {
      dialed = env;
      children.push(new FakeChild());
      return child() as unknown as ChildProcessWithoutNullStreams;
    },
  });
  const trace = () => dialed?.["PLXD_CONNECT_TRACE"];
  const up = (route: string, startId = "run-1") => {
    child().stderr.emit("data", Buffer.from(`plxd dial: connected over ${route}\n`));
    child().handshake("log-1", startId);
  };
  connection.start();
  up("relay:abc123");
  expect(lines.at(-1)).toBe(
    `client_connect host=mini route=relay plxd=0.1.0 attempts=1 trace=${trace()}`,
  );

  // The relay closed the stream, and plxd dial said so before it exited.
  vi.advanceTimersByTime(5_000);
  const ended = `plxd dial: relay stream ended code=4409 reason="replaced"\n`;
  child().stderr.emit("data", Buffer.from(ended));
  child().emit("close", 1, null);
  expect(lines.at(-1)).toBe(
    `client_disconnect host=mini route=relay reason=transport_closed lived_ms=5000 trace=${trace()} exit=1 relay_code=4409 relay_reason=replaced`,
  );

  // Back on the LAN a second later, to a plxd that restarted meanwhile.
  vi.advanceTimersByTime(1_000);
  up("192.168.1.5:7341", "run-2");
  expect(lines.at(-1)).toBe(
    `client_connect host=mini route=lan plxd=0.1.0 attempts=1 trace=${trace()} down_ms=1000 last_reason=transport_closed plxd_restarted=true`,
  );

  // A close reason that reads like a route is no route.
  child().stderr.emit(
    "data",
    Buffer.from(`plxd dial: relay stream ended code=1 reason="connected over 127.0.0.1"\n`),
  );

  // Silent past the liveness timer.
  vi.advanceTimersByTime(30_000 + 10_000);
  expect(lines.at(-1)).toContain("route=lan reason=liveness_timeout lived_ms=40000");

  // No token, route address, or relay id reaches a line.
  expect(lines.join("\n")).not.toMatch(/abc123|192\.168/);

  // The app moving it to a better route, then closing it, each say so once it's up.
  vi.advanceTimersByTime(1_000);
  up("relay:abc123");
  connection.reconnect();
  expect(lines.at(-1)).toContain("reason=better_route");
  up("192.168.1.5:7341");
  connection.reconnect("new_device_key");
  expect(lines.at(-1)).toContain("reason=new_device_key");
  up("192.168.1.5:7341");
  connection.dispose();
  expect(lines.at(-1)).toContain("reason=app_closed");
  expect(lines.filter((line) => line.startsWith("client_disconnect"))).toHaveLength(5);
});

test("each try at an account computer has an id, and one that fails says where it stopped", () => {
  const lines: string[] = [];
  const tries = () => lines.filter((line) => line.startsWith("client_attempt"));
  const envs: Record<string, string>[] = [];
  const connection = new Connection({
    command: () => ["/bin/plxd", "dial"],
    account: "mini",
    clientVersion: "0.0.1",
    env: () => ({ PLXD_RELAY_TOKEN: "token" }),
    onState: (next) => states.push(next),
    writeLog: (line) => lines.push(line.slice(25)),
    spawn: (_file, _args, env) => {
      envs.push(env!);
      children.push(new FakeChild());
      return child() as unknown as ChildProcessWithoutNullStreams;
    },
  });
  const id = () => envs.at(-1)!["PLXD_CONNECT_TRACE"]!;
  const say = (line: string) => child().stderr.emit("data", Buffer.from(`plxd dial: ${line}\n`));
  const failed = () => {
    const now = state();
    return now?.status === "failed" ? now.error : undefined;
  };

  // plxd dial said where, in a line the tooltip leaves out.
  connection.start();
  expect(envs[0]).toMatchObject({ PLXD_RELAY_TOKEN: "token", PLXD_CONNECT_NAME: "mini" });
  const first = id();
  say("could not reach the paired computer: relay: 503");
  say(`attempt ${first} stopped at stream: offline`);
  child().emit("close", 4, null);
  expect(failed()).toMatchObject({
    reason: "exited",
    stderr: "plxd dial: could not reach the paired computer: relay: 503",
    attempt: { id: first, stage: "stream", reason: "offline" },
  });
  expect(tries()).toEqual([
    `client_attempt host=mini trace=${first} stage=stream reason=offline exit=4`,
  ]);

  // An older one doesn't, so the renderer gets nothing, and the log still has the id.
  vi.advanceTimersByTime(1_000);
  expect(id()).not.toBe(first);
  child().emit("close", 4, null);
  expect(failed()).toBeDefined();
  expect(failed()!.attempt).toBeUndefined();
  expect(tries().at(-1)).toBe(`client_attempt host=mini trace=${id()} exit=4`);

  // Once there's a route, what fails is the session.
  vi.advanceTimersByTime(2_000);
  say("connected over relay:abc123");
  child().reply({ id: child().request("initialize").id, error: incompatible });
  expect(failed()!.attempt).toEqual({ id: id(), stage: "session", reason: "incompatible" });
  // The handshake says which side is the older one, and the log has what plxd's own can't.
  expect(failed()!.message).toMatch(/Update (plxd|the app)\.$/);
  expect(tries().at(-1)).toBe(
    `client_attempt host=mini trace=${id()} stage=session reason=incompatible`,
  );
  connection.retry();
  say("connected over relay:abc123");
  vi.advanceTimersByTime(20_000);
  expect(failed()!.attempt).toEqual({ id: id(), stage: "session", reason: "timeout" });
  expect(failed()!.message).not.toContain("asleep");

  // One that came up is in the connection log by its id, and its end is no failed try.
  vi.advanceTimersByTime(1_000);
  child().handshake();
  expect(lines.at(-1)).toContain(`client_connect host=mini`);
  expect(lines.at(-1)).toContain(`trace=${id()}`);
  child().emit("close", 1, null);
  expect(lines.at(-1)).toContain(`trace=${id()}`);
  expect(failed()!.attempt).toBeUndefined();
  expect(tries()).toHaveLength(4);

  // Out of time with nothing from plxd dial, so nobody knows where.
  vi.advanceTimersByTime(1_000 + 20_000);
  expect(failed()!.message).toContain("initialize failed");
  expect(failed()!.attempt).toBeUndefined();
  connection.dispose();
});

test("while Parallax Connect is paused, the same network is dialed at its pace and the relay after minutes, or at once when asked (PLX-2017)", () => {
  const relay = "relay:abc123";
  const direct = "192.168.1.20:7341";
  const pause = new ConnectPause();
  const computer = (routes: string[]) => {
    const rest = new RelayRest(() => routes, pause);
    const dials: string[][] = [];
    let id = "";
    const connection = new Connection({
      command: () => ["/bin/plxd", "dial", ...rest.dial()],
      account: "mini",
      rest,
      clientVersion: "0.0.1",
      onState: (next) => states.push(next),
      writeLog: () => {},
      spawn: (_file, [, ...dialed], env) => {
        id = env!["PLXD_CONNECT_TRACE"]!;
        dials.push(dialed);
        children.push(new FakeChild());
        const stop = dialed.includes(relay) ? "relay: paused" : "listener: unreachable";
        const made = child();
        setTimeout(() => {
          made.stderr.emit("data", Buffer.from(`plxd dial: attempt ${id} stopped at ${stop}\n`));
          made.emit("close", 4, null);
        }, 100);
        return made as unknown as ChildProcessWithoutNullStreams;
      },
    });
    connection.start();
    return { connection, dials };
  };
  const says = () => {
    const now = state();
    return now?.status === "failed" ? [now.error.message, now.error.attempt?.reason] : undefined;
  };
  const paused = [
    "Parallax Connect is paused. mini reconnects by itself once it's back, and still works on the same network.",
    "paused",
  ];

  const near = computer([direct, relay]);
  vi.advanceTimersByTime(4 * 60_000);
  expect(near.dials[0]).toEqual([direct, relay]);
  expect(near.dials.length).toBeGreaterThan(20);
  expect(near.dials.slice(1).flat()).not.toContain(relay);
  expect(says()).toEqual(paused);
  near.connection.dispose();

  pause.end();
  const far = computer([relay]);
  vi.advanceTimersByTime(4 * 60_000);
  expect(far.dials).toHaveLength(1);
  expect(says()).toEqual(paused);
  // The user asks.
  pause.end();
  far.connection.retry();
  expect(far.dials).toHaveLength(2);
  vi.advanceTimersByTime(4 * 60_000);
  expect(far.dials).toHaveLength(2);
  // By itself, within 10 minutes.
  vi.advanceTimersByTime(6 * 60_000 + 11_000);
  expect(far.dials).toHaveLength(3);
  far.connection.dispose();
});

test("a stop has its sentence only where that's sure to be true, and a paired computer keeps its own advice", () => {
  let signedOut = true;
  const say = (kind: "account" | "lan", stop: string, code = 4) => {
    let id = "";
    const connection = new Connection({
      command: () => ["/bin/plxd", "dial"],
      [kind]: "mini",
      clientVersion: "0.0.1",
      onState: (next) => states.push(next),
      signedOut: () => signedOut,
      writeLog: () => {},
      spawn: (_file, _args, env) => {
        id = env!["PLXD_CONNECT_TRACE"]!;
        children.push(new FakeChild());
        return child() as unknown as ChildProcessWithoutNullStreams;
      },
    });
    connection.start();
    child().stderr.emit("data", Buffer.from(`plxd dial: attempt ${id} stopped at ${stop}\n`));
    child().emit("close", code, null);
    const now = state();
    connection.dispose();
    return now?.status === "failed" ? now.error.message : undefined;
  };
  const unreachable = "Couldn't reach mini. Check that it's on, and that";
  const lanAdvice = "Check that it's on, on the same network, and that Same network is on there.";

  expect(say("account", "signIn: noToken")).toBe(
    "You're signed out of Parallax. Sign in, then try again.",
  );
  // Signed in, with no fresh token yet.
  signedOut = false;
  expect(say("account", "signIn: noToken")).toContain(unreachable);
  expect(say("account", "signIn: unreachable")).toContain("can't reach Clerk");
  for (const reason of ["unreachable", "timeout"])
    expect(say("account", `relay: ${reason}`)).toBe("This computer can't reach Parallax Connect.");
  expect(say("account", "stream: offline")).toContain("mini may be asleep");
  // It had answered, so it isn't asleep.
  expect(say("account", "access: timeout")).toContain(unreachable);
  expect(say("account", "access: notApproved", 5)).toBe("mini hasn't let this computer in yet.");

  expect(say("lan", "stream: offline")).toContain(lanAdvice);
  expect(say("lan", "stream: notFound")).toContain(lanAdvice);
  expect(say("lan", "listener: unreachable")).toContain(lanAdvice);
  expect(say("lan", "access: notApproved", 5)).toContain(
    "Remove it, then pair again with a new code.",
  );
  expect(say("lan", "key: wrongKey")).toContain("Another computer answered in place of mini");
});

test("handshakes, then heartbeats, and reconnects when plxd goes silent", () => {
  connect();
  expect(child().request("initialize").params).toMatchObject({
    protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
    client: { name: "parallax", version: "0.0.1" },
  });
  expect(state()).toEqual({ status: "connecting" });
  child().handshake();
  expect(state()).toEqual({ status: "connected", plxd: "0.1.0", protocol: 1, capabilities: {} });

  vi.advanceTimersByTime(30_000);
  const health = child().request("host/health");
  child().reply({ id: health.id, result: { uptimeSeconds: 30, store: "ok", runningAgents: 0 } });
  vi.advanceTimersByTime(10_000);
  expect(state()?.status).toBe("connected");

  vi.advanceTimersByTime(20_000 + 10_000); // The next heartbeat gets no answer.
  expect(child().kill).toHaveBeenCalled();
  expect(state()).toMatchObject({
    status: "failed",
    error: { reason: "unresponsive" },
    retrying: true,
  });
  vi.advanceTimersByTime(1000);
  expect(children).toHaveLength(2);
});

/**
 * Wakes a connection after `silentMs` with nothing sent. Gives how long after the wake it dials
 * again when the dead socket stays silent, or closes as soon as something is sent on it.
 */
function wakeAfter(silentMs: number, socket: "silent" | "closes", destination?: string) {
  const connection = connect(destination);
  child().handshake();
  const [slept, dials] = [child(), children.length];
  // A sleep: the clock moves and no timer runs.
  vi.setSystemTime(Date.now() + silentMs);
  const woke = Date.now();
  connection.heartbeat();
  const asked = slept.request("host/health") !== undefined;
  if (asked && socket === "closes") slept.emit("close", 1, null);
  while (children.length === dials) vi.advanceTimersByTime(100);
  return { connection, asked, wait: Date.now() - woke };
}

test("a wake past plxd's 90 s idle limit dials another computer at once, and asks first otherwise (PLX-1893)", () => {
  const wake = (...args: Parameters<typeof wakeAfter>) => {
    const { connection, asked, wait } = wakeAfter(...args);
    connection.dispose();
    return { asked, wait };
  };
  const long = 10 * 60_000;
  expect(wake(long, "silent", "studio")).toEqual({ asked: false, wait: 0 });
  expect(wake(long, "closes", "studio")).toEqual({ asked: false, wait: 0 });
  expect(wake(80_000, "silent", "studio")).toEqual({ asked: true, wait: 11_000 });
  // The local plxd slept too, so its connection may be alive.
  expect(wake(long, "silent")).toEqual({ asked: true, wait: 11_000 });
});

test("a wake with no network yet retries with backoff, and at once when it's back (PLX-1893)", () => {
  const { connection } = wakeAfter(10 * 60_000, "silent", "studio");
  child().emit("close", 255, null);
  expect(state()).toMatchObject({ status: "failed", retrying: true });
  const dials = children.length;
  vi.advanceTimersByTime(1000);
  expect(children).toHaveLength(dials + 1);
  child().emit("close", 255, null);
  // What hosts.ts does on `online`.
  connection.retry();
  expect(children).toHaveLength(dials + 2);
  connection.dispose();
});

test("an incompatible protocol stops retrying until retry()", () => {
  const connection = connect();
  child().reply({ id: child().request("initialize").id, error: incompatible });
  expect(state()).toMatchObject({
    status: "failed",
    // Its version rides along, so a packaged app can replace an old plxd (hosts.ts).
    error: { reason: "incompatibleProtocol", plxd: "0.1.0" },
    retrying: false,
  });
  vi.advanceTimersByTime(60_000);
  expect(children).toHaveLength(1);
  connection.retry();
  expect(children).toHaveLength(2);
});

test("reports attach's exit code and stderr, and backs off from 1 s to 10 s", () => {
  expect([0, 1, 2, 3, 4, 5].map((n) => backoffMs(n))).toEqual([
    1000, 2000, 4000, 8000, 10_000, 10_000,
  ]);
  // keepServing's (hosts.ts): at most once every 5 minutes.
  expect([4, 8, 9, 20].map((n) => backoffMs(n, 300_000))).toEqual([
    16_000, 256_000, 300_000, 300_000,
  ]);
  connect();
  child().stderr.emit("data", Buffer.from("plxd attach: timed out\n"));
  child().emit("close", 4, null);
  expect(state()).toMatchObject({
    status: "failed",
    error: { reason: "exited", exitCode: 4, stderr: "plxd attach: timed out" },
    retrying: true,
  });
  vi.advanceTimersByTime(999);
  expect(children).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(children).toHaveLength(2);
  child().emit("close", 4, null);
  expect(state()).toMatchObject({ error: { exitCode: 4 } });
  expect(state()).not.toHaveProperty("error.stderr"); // The first run's stderr isn't carried over.
  vi.advanceTimersByTime(1999);
  expect(children).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(children).toHaveLength(3);
});

test("resumes a subscription from the last seq after a reconnect", () => {
  const connection = connect();
  child().handshake();
  const messages: SubscriptionMessage[] = [];
  connection.subscribe({ after: 0, logId: "log-1" }, (message) => messages.push(message));
  const subscribe = child().request("events/subscribe");
  expect(subscribe.params).toEqual({ after: 0 });

  // The response and its first events in one chunk: none may be lost.
  const event = (seq: number) => ({
    method: "events/event",
    params: { subscription: "sub-1", seq, time: "2026-09-27T00:00:00Z", event: { kind: "x" } },
  });
  child().reply({ id: subscribe.id, result: { subscription: "sub-1" } }, event(1), event(2));
  expect(messages.map((message) => message.type === "event" && message.event.seq)).toEqual([1, 2]);

  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  child().handshake();
  expect(child().request("events/subscribe").params).toEqual({ after: 2 });
});

test("a watch starts from its snapshot, and resumes after its last seq on a reconnect or a resync (0059)", () => {
  const connection = connect();
  child().handshake();
  const messages: WatchMessage[] = [];
  connection.watch({ threadId: "t-1" }, (message) => messages.push(message));
  const first = child().request("orchestration/subscribeThread");
  expect(first.params).toEqual({ threadId: "t-1" });
  const event = (seq: number) => ({
    method: "events/event",
    params: { subscription: "sub-1", seq, time: "2026-09-27T00:00:00Z", event: { kind: "x" } },
  });
  const snapshot = { seq: 4, thread: {}, runs: [], events: [], more: false, requests: [] };
  // The response and its first events in one chunk: none may be lost, and none is a repeat.
  child().reply({ id: first.id, result: { subscription: "sub-1", snapshot } }, event(4), event(5));
  expect(messages.map((m) => (m.type === "event" ? m.event.seq : m.type))).toEqual(["snapshot", 5]);

  // A reconnect asks for the gap after the last seq; plxd replays it, with no snapshot.
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  child().handshake();
  const resumed = child().request("orchestration/subscribeThread");
  expect(resumed.params).toEqual({ threadId: "t-1", afterSeq: 5 });
  child().reply(
    { id: resumed.id, result: { subscription: "sub-2" } },
    {
      ...event(6),
      params: { ...event(6).params, subscription: "sub-2" },
    },
  );
  expect(messages.at(-1)).toMatchObject({ type: "event", event: { seq: 6 } });

  // Fallen behind, it asks again after its last seq, and plxd answers with a fresh snapshot.
  child().reply({ method: "events/resync", params: { subscription: "sub-2" } });
  const again = child().request("orchestration/subscribeThread");
  expect(again.params).toEqual({ threadId: "t-1", afterSeq: 6 });
  child().reply({
    id: again.id,
    result: { subscription: "sub-3", snapshot: { ...snapshot, seq: 90 } },
  });
  expect(messages.at(-1)).toMatchObject({ type: "snapshot", snapshot: { seq: 90 } });

  // A new log numbers from scratch. The watch went behind `initialize` after its old seq, so its
  // answer and events are dropped, and it starts again from a snapshot.
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  const early = child().request("orchestration/subscribeThread");
  expect(early.params).toEqual({ threadId: "t-1", afterSeq: 90 });
  child().handshake("log-2");
  const heard = messages.length;
  child().reply(
    { id: early.id, result: { subscription: "sub-4" } },
    { ...event(91), params: { ...event(91).params, subscription: "sub-4" } },
  );
  expect(messages).toHaveLength(heard);
  expect(child().request("events/unsubscribe").params).toEqual({ subscription: "sub-4" });
  expect(child().request("orchestration/subscribeThread").params).toEqual({ threadId: "t-1" });
});

test("chat and Changes keep separate run views of the same thread across reconnects", () => {
  const connection = connect();
  child().handshake();
  const chat = { threadId: "t-1", chat: true };
  const changes = { threadId: "t-1" };
  connection.watch(chat, () => {});
  connection.watch(changes, () => {});
  const watches = () =>
    child()
      .sent.filter((m) => m.method === "orchestration/subscribeThread")
      .map((m) => m.params);
  expect(watches()).toEqual([chat, changes]);
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  child().handshake();
  expect(watches()).toEqual([chat, changes]);
});

test("a disposed connection ends each watch with an error, so its owner opens it again", () => {
  const connection = connect();
  child().handshake();
  const ended = vi.fn();
  connection.watch({ threadId: "t-1" }, ended);
  connection.dispose();
  expect(ended).toHaveBeenCalledWith({
    type: "error",
    error: { code: expect.any(Number), message: expect.any(String) },
  });
});

test("routes a terminal's output, and opens a shell again after a reconnect (PLX-637)", async () => {
  const connection = connect();
  const capabilities = { terminals: {} };
  child().reply({ id: child().request("initialize").id, result: { ...initialized, capabilities } });
  const key = { threadId: "t1", terminalId: "drawer:local/t1" };
  const shell = { ...key, cwd: "/wt", cols: 80, rows: 24 };
  const command = { program: "codex", args: ["login"], env: {} };
  const signIn = { threadId: "", terminalId: "1:sign-in", command, cols: 80, rows: 24 };
  const shown: TerminalMessage[] = [];
  const signedIn: TerminalMessage[] = [];
  connection.attachTerminal(shell, (message) => shown.push(message));
  connection.attachTerminal(signIn, (message) => signedIn.push(message));
  const opened = connection.openTerminal(shell);
  child().reply({ id: child().request("terminal/open").id, result: {} });
  expect(await opened).toBeUndefined();
  child().reply(
    { method: "terminal/output", params: { ...key, data: "$ ", replay: true } },
    { method: "terminal/output", params: { ...key, data: "ls\r\n" } },
  );
  expect(shown).toEqual([
    { type: "replay", data: "$ " },
    { type: "data", data: "ls\r\n" },
  ]);
  connection.writeTerminal(key, "pwd\r");
  expect(child().request("terminal/write").params).toEqual({ ...key, data: "pwd\r" });
  connection.resizeTerminal(key, 100, 30);

  // plxd ends a command with its connection; a shell comes back at its last size.
  child().emit("close", 0, null);
  expect(signedIn).toEqual([{ type: "exit", exitCode: -1 }]);
  vi.advanceTimersByTime(1000);
  child().reply({ id: child().request("initialize").id, result: { ...initialized, capabilities } });
  expect(child().request("terminal/open").params).toEqual({ ...shell, cols: 100, rows: 30 });
  child().reply({ method: "terminal/exit", params: { ...key, exitCode: 0 } });
  expect(shown.at(-1)).toEqual({ type: "exit", exitCode: 0 });
});

test("resyncRequired ends the subscription with a resync", () => {
  const connection = connect();
  child().handshake();
  const listener = vi.fn();
  connection.subscribe({ after: 1, logId: "log-1" }, listener);
  child().reply({ id: child().request("events/subscribe").id, error: resyncRequired });
  expect(listener).toHaveBeenCalledWith({ type: "resync" });
});

test("events/resync ends only its subscription, and the connection stays up", () => {
  const connection = connect();
  expect(child().request("initialize").params).toMatchObject({
    capabilities: { resyncNotice: {}, projects: {} },
  });
  child().handshake();
  const lagging = vi.fn();
  const other = vi.fn();
  connection.subscribe({ after: 0, logId: "log-1" }, lagging);
  const first = child().request("events/subscribe");
  connection.subscribe({ after: 0, logId: "log-1" }, other);
  const second = child().request("events/subscribe");
  child().reply(
    { id: first.id, result: { subscription: "sub-1" } },
    { id: second.id, result: { subscription: "sub-2" } },
    { method: "events/resync", params: { subscription: "sub-1" } },
    {
      method: "events/event",
      params: { subscription: "sub-2", seq: 7, time: "2026-09-27T00:00:00Z", event: { kind: "x" } },
    },
  );
  expect(lagging.mock.calls).toEqual([[{ type: "resync" }]]);
  expect(other).toHaveBeenCalledWith(expect.objectContaining({ type: "event" }));
  expect(other).not.toHaveBeenCalledWith({ type: "resync" });
  expect(state()?.status).toBe("connected");
  expect(children).toHaveLength(1);
});

test("a drop after host/updating says updating until it's back, with its status still real", () => {
  connect();
  child().handshake();
  child().reply({ method: "host/updating", params: {} });
  expect(state()).toEqual(expect.objectContaining({ status: "connected" }));
  child().emit("close", 0, null);
  expect(state()).toEqual(expect.objectContaining({ status: "failed", updating: true }));
  vi.advanceTimersByTime(1000);
  expect(state()).toEqual({ status: "connecting", updating: true });
  child().handshake();
  expect(state()?.status).toBe("connected");
  expect(state()?.updating).toBeUndefined();
  // That notice is spent, so the next drop is an ordinary one.
  child().emit("close", 0, null);
  expect(state()?.updating).toBeUndefined();
});

test("a plxd not back within the notice shows its real state", () => {
  connect();
  child().handshake();
  child().reply({ method: "host/updating", params: {} });
  child().emit("close", 0, null);
  vi.advanceTimersByTime(UPDATE_NOTICE_MS - 1);
  expect(state()?.updating).toBe(true);
  vi.advanceTimersByTime(1);
  expect(state()?.updating).toBeUndefined();
  expect(state()?.status).not.toBe("connected");
});

test("a notice that runs out while still connected sends no state", () => {
  connect();
  child().handshake();
  child().reply({ method: "host/updating", params: {} });
  const before = states.length;
  for (let waited = 0; waited < UPDATE_NOTICE_MS; waited += 30_000) {
    vi.advanceTimersByTime(30_000);
    const health = child().request("host/health");
    child().reply({ id: health.id, result: { uptimeSeconds: 1, store: "ok", runningAgents: 0 } });
  }
  expect(states).toHaveLength(before);
});

test("a drop with no notice, as from an older plxd, doesn't say updating", () => {
  connect();
  child().handshake();
  child().emit("close", 0, null);
  expect(state()?.updating).toBeUndefined();
});

test("an unknown notification changes nothing", () => {
  connect();
  child().handshake();
  const before = states.length;
  child().reply({ method: "host/fromTheFuture", params: { anything: 1 } });
  expect(states).toHaveLength(before);
  expect(children).toHaveLength(1);
});

test("a new logId after a reconnect ends every subscription with a resync", () => {
  const connection = connect();
  child().handshake("log-1");
  const listener = vi.fn();
  connection.subscribe({ after: 5, logId: "log-1" }, listener);
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  // It went behind `initialize`, before the answer said the log is new: its answer and events
  // are dropped, and it's ended once, unsubscribed.
  const early = child().request("events/subscribe");
  child().handshake("log-2");
  expect(listener).not.toHaveBeenCalled();
  child().reply(
    { id: early.id, result: { subscription: "sub-9" } },
    { method: "events/event", params: { subscription: "sub-9", seq: 6, time: "", event: {} } },
  );
  expect(listener.mock.calls).toEqual([[{ type: "resync" }]]);
  expect(child().request("events/unsubscribe").params).toEqual({ subscription: "sub-9" });
  expect(child().sent.filter((message) => message.method === "events/subscribe")).toHaveLength(1);
});

test("subscriptions and watches go behind initialize, before its answer, once (PLX-1480)", () => {
  const connection = connect("host");
  child().handshake();
  connection.subscribe({ after: 0, logId: "log-1" }, () => {});
  connection.watch({ threadId: "t-1" }, () => {});
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  const methods = () => child().sent.map((message) => message.method);
  const early = ["initialize", "events/subscribe", "orchestration/subscribeThread"];
  expect(methods()).toEqual(early);
  child().handshake();
  expect(methods()).toEqual(early);
});

test("what went behind a failed initialize is dropped, and the next connection sends it", () => {
  const connection = connect("host");
  child().handshake();
  const listener = vi.fn();
  connection.subscribe({ after: 3, logId: "log-1" }, listener);
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  const failed = child();
  failed.reply(
    { id: failed.request("initialize").id, error: { code: -32603, message: "broken" } },
    {
      id: failed.request("events/subscribe").id,
      error: { code: -32002, message: "initialize must be the first request" },
    },
  );
  expect(listener).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10_000);
  expect(child()).not.toBe(failed);
  child().handshake();
  expect(child().request("events/subscribe").params).toEqual({ after: 3 });
  expect(listener).not.toHaveBeenCalled();
});

test("on a cold connect, a watch opened before initialize answers goes right behind it (PLX-1480)", () => {
  const connection = connect("host");
  expect(state()).toEqual({ status: "connecting" });
  const messages: WatchMessage[] = [];
  connection.watch({ shell: true }, (message) => messages.push(message));
  const shell = child().request("orchestration/subscribeShell");
  expect(child().sent.map((message) => message.method)).toEqual([
    "initialize",
    "orchestration/subscribeShell",
  ]);
  expect(shell.params).toEqual({});
  child().handshake();
  expect(child().sent).toHaveLength(2);
  child().reply({ id: shell.id, result: { subscription: "sub-1", snapshot: { seq: 4 } } });
  expect(messages).toMatchObject([{ type: "snapshot", snapshot: { seq: 4 } }]);
});

test("a watch opened during a refused initialize gets initialize's error, not its own", () => {
  const connection = connect("host");
  const listener = vi.fn();
  connection.watch({ shell: true }, listener);
  const refused = child();
  refused.reply(
    { id: refused.request("initialize").id, error: incompatible },
    {
      id: refused.request("orchestration/subscribeShell").id,
      error: { code: -32002, message: "initialize must be the first request" },
    },
  );
  expect(state()).toMatchObject({ status: "failed", error: { reason: "incompatibleProtocol" } });
  expect(listener).not.toHaveBeenCalled();
});

test("a mutating request sends commandId and its timeout retry reuses it", async () => {
  const connection = connect();
  child().handshake();
  const params = { orchestrator: "01901234-5678-7abc-89ab-cdef01234567" };
  const first = connection.request("orchestrator/delete", params);
  const sent = child().request("orchestrator/delete");
  expect(sent.params?.["commandId"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  child().reply({ id: sent.id, error: { code: -32800, message: "timeout" } });
  await Promise.resolve();
  const again = child().request("orchestrator/delete");
  expect(again.params?.["commandId"]).toBe(sent.params?.["commandId"]);
  child().reply({ id: again.id, result: {} });
  await first;

  const next = connection.request("orchestrator/delete", params);
  const third = child().request("orchestrator/delete");
  expect(third.params?.["commandId"]).not.toBe(sent.params?.["commandId"]);
  child().reply({ id: third.id, result: {} });
  await next;
});

test("a request retries after reconnect with its original command id", async () => {
  const connection = connect();
  child().handshake();
  const pending = connection.request("orchestrator/delete", {
    orchestrator: "01901234-5678-7abc-89ab-cdef01234567",
  });
  const sent = child().request("orchestrator/delete");
  child().emit("close", 1, null);
  await Promise.resolve();
  connection.retry();
  child().handshake();
  await Promise.resolve();
  const retried = child().request("orchestrator/delete");
  expect(retried.params?.["commandId"]).toBe(sent.params?.["commandId"]);
  child().reply({ id: retried.id, result: {} });
  expect(await pending).toEqual({ result: {}, logId: "log-1" });
});

test("a plxd from before 0093 gets the old names and answers in the new ones", async () => {
  const connection = connect();
  const capabilities = { coordinator: {}, projectEdit: {} };
  child().reply({ id: child().request("initialize").id, result: { ...initialized, capabilities } });
  expect(state()).toMatchObject({
    capabilities: { coordinator: {}, orchestrator: {}, orchestratorEdit: {} },
  });
  const listed = connection.request("orchestrator/list", {});
  const old = { id: "o1", name: "fly", repoPath: "/r", coordinator: "r1" };
  child().reply({ id: child().request("project/list").id, result: { projects: [old], seq: 4 } });
  expect(await listed).toMatchObject({
    result: { orchestrators: [{ id: "o1", run: "r1" }], seq: 4 },
  });
});

test("a subscribe after a new logId, with a seq from the old log, resyncs", async () => {
  const connection = connect();
  child().handshake("log-1");
  const answer = connection.request("orchestrator/list", {});
  child().reply({
    id: child().request("orchestrator/list").id,
    result: { orchestrators: [], seq: 40 },
  });
  const snapshot = await answer;
  expect(snapshot).toEqual({ result: { orchestrators: [], seq: 40 }, logId: "log-1" });
  if (!("result" in snapshot)) return;

  // plxd starts over with a fresh log before the renderer subscribes.
  child().emit("close", 0, null);
  vi.advanceTimersByTime(1000);
  child().handshake("log-2");
  const listener = vi.fn();
  connection.subscribe({ after: snapshot.result.seq, logId: snapshot.logId }, listener);
  expect(listener).toHaveBeenCalledWith({ type: "resync" });
  expect(child().sent.some((message) => message.method === "events/subscribe")).toBe(false);
});

test("an SSH host runs attach through ssh with 0022's options", () => {
  connect("mini");
  const control =
    process.platform === "win32"
      ? "ControlPath=none"
      : "ControlMaster=no -o ControlPath=~/.ssh/parallax-%C";
  expect(spawned.map((argv) => argv.join(" "))).toEqual([
    `ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ${control} -- mini plxd attach`,
  ]);
  child().handshake();
  expect(state()).toMatchObject({ status: "connected" });
});

// Proves this OS's ssh, Windows' OpenSSH included, accepts the options (0023). `-G` only prints
// the resolved config, so nothing connects.
test.skipIf(spawnSync("ssh", ["-V"]).error)("this OS's ssh accepts the command line", () => {
  const [ssh, ...args] = sshCommand("example.invalid");
  const run = spawnSync(ssh!, ["-G", ...args], { encoding: "utf8" });
  expect(run.stderr).not.toMatch(/Bad configuration option|unsupported option/i);
  expect(run.status).toBe(0);
});

test("text from the host's shell before the handshake fails at once, without retrying", () => {
  connect("mini");
  child().stdout.emit("data", Buffer.from("Welcome to mini!\n"));
  expect(child().kill).toHaveBeenCalled();
  expect(state()).toMatchObject({
    status: "failed",
    error: { reason: "sshSetup", message: expect.stringContaining("mini's shell printed text") },
    retrying: false,
  });
  vi.advanceTimersByTime(60_000);
  expect(children).toHaveLength(1);
});

test("an ssh error that needs the user stops retrying until retry()", () => {
  const connection = connect("mini");
  child().stderr.emit("data", Buffer.from("Host key verification failed.\r\n"));
  child().emit("close", 255, null);
  expect(state()).toMatchObject({
    status: "failed",
    error: { reason: "sshSetup", exitCode: 255, stderr: "Host key verification failed." },
    retrying: false,
  });
  vi.advanceTimersByTime(60_000);
  expect(children).toHaveLength(1);
  connection.retry();
  expect(children).toHaveLength(2);
});

// The reason decides whether the connection retries (`fail`): only what the user must fix stops it.
test("an exit's reason: setup the user must do, a missing plxd, a refusal, or a passing failure", () => {
  const changed = "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@";
  const denied = "me@mini: Permission denied (publickey,password,keyboard-interactive).";
  const cases: [number, string, ConnectionError["reason"], string?][] = [
    [255, "Host key verification failed.", "sshSetup"],
    [255, `${changed}\nHost key verification failed.`, "sshSetup"],
    [255, denied, "sshSetup"],
    [127, "zsh:1: command not found: plxd", "notFound"],
    // cmd.exe on a Windows host.
    [1, "'plxd' is not recognized as an internal or external command,", "notFound"],
    [255, "ssh: Could not resolve hostname mini: nodename nor servname provided", "exited"],
    [255, "ssh: connect to host mini port 22: Operation timed out", "exited"],
    [4, "plxd attach: timed out", "exited"],
    // A LAN computer that no longer knows this one, and one that's just unreachable.
    [5, "", "refused", "Studio"],
    [4, "", "exited", "Studio"],
  ];
  for (const [code, stderr, reason, lan] of cases) {
    const destination = lan ? undefined : "mini";
    expect(
      exitError(code, null, stderr, destination, "darwin", undefined, lan).reason,
      stderr,
    ).toBe(reason);
  }
});
