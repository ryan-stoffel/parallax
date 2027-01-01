// @ts-check
// A fake `plxd attach` for the connect tests: JSON-RPC on stdio, with the relay behind it faked
// too. FAKE_PLXD is its starting state as JSON, and each request is appended to FAKE_PLXD_LOG as
// a JSON line. A token other than `good-token` is refused, as the relay refuses a bad one.
//
// State: `relay` and `remote` (settings), `registered`, `connects` (false keeps the relay
// unreachable), `pending` (a new device's request), `pairAfterCodes` (the setup code count after
// which a device pairs), `pairInMs` (how long after that code it pairs), `expiresInMs` (each
// setup code's life), `idleMs` (when set, it exits after that long without a request, as plxd
// closes a silent connection), `noCheck` (it has no `relay/check`, as an older plxd), `store` (whether
// it opened its database), `runningAgents` (null for a plxd that doesn't say), `release` (its version),
// `silent` (a method it never answers), and
// `requireApproval` and `proven` (0116), which an older plxd leaves out, with `joinsInMs` (how long
// after the first code a device lets itself in, 0 for before plx gets that code) or `joinsOnline` (one
// does as soon as the computer can be reached).

import { appendFileSync } from "node:fs";

const HOST_ID = "tX7O-_vCPIBZoydFYwEZwysPFXJgEwKcg_pLNX-XhFE";
const state = {
  relay: false,
  remote: false,
  registered: false,
  connects: true,
  /** @type {object | undefined} */
  pending: undefined,
  pairAfterCodes: 1,
  pairInMs: 30,
  expiresInMs: 600_000,
  /** @type {number | undefined} */
  idleMs: undefined,
  noCheck: false,
  store: "ok",
  /** @type {number | null} */
  runningAgents: 0,
  release: "0.0.0-test",
  /** @type {string | undefined} */
  silent: undefined,
  /** @type {boolean | undefined} */
  requireApproval: undefined,
  /** @type {boolean | undefined} */
  proven: undefined,
  /** @type {number | undefined} */
  joinsInMs: undefined,
  joinsOnline: false,
  ...JSON.parse(process.env["FAKE_PLXD"] ?? "{}"),
};
let version = 1;
let codes = 0;
/** @type {string | undefined} */
let setupApproved;
const joined = [{ thumbprint: "old", name: "Old phone", joinedAt: "2026-12-01T00:00:00Z" }];
/** @type {(() => void)[]} */
let waiters = [];
const changed = () => {
  version++;
  for (const wake of waiters) wake();
  waiters = [];
};

const join = () => {
  joined.push({ thumbprint: "new", name: "iPhone", joinedAt: "2026-12-27T00:00:00Z" });
  changed();
};

const access = () => ({
  version,
  account: state.registered ? "user_2abc" : undefined,
  approvedClients: ["NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs"],
  removedClients: [],
  approvedHosts: [],
  pending: state.pending,
  setupApproved,
  ...(state.requireApproval !== undefined && {
    requireApproval: state.requireApproval,
    proven: state.proven,
    joinedClients: joined,
  }),
});

/** @type {Record<string, (params: any) => unknown>} */
const methods = {
  initialize: () => ({ plxd: state.release, protocol: 1 }),
  "host/health": () => ({ uptimeSecs: 1, store: state.store, runningAgents: state.runningAgents }),
  "relay/register": ({ token }) => {
    if (token !== "good-token") throw new Error("The relay refused the sign-in. Sign in again.");
    state.registered = true;
    return { sessions: [], listening: state.remote, pairing: false };
  },
  "host/settings/set": (params) => {
    if (params.relay !== undefined) state.relay = params.relay;
    if (params.remote !== undefined) state.remote = params.remote;
    if (state.joinsOnline && state.relay && state.remote) join();
    return { autoResume: true, relay: state.relay, remote: state.remote };
  },
  "host/settings/get": () => ({ autoResume: true, relay: state.relay, remote: state.remote }),
  "remote/sessions": () => ({
    sessions: [],
    listening: state.remote,
    pairing: false,
    relay: state.relay
      ? state.connects && state.registered
        ? { connected: true }
        : { connected: false, problem: "Couldn't reach Parallax Relay." }
      : undefined,
  }),
  "relay/hosts": ({ token }) => {
    if (token !== "good-token") throw new Error("The relay refused the sign-in.");
    return { hosts: [{ hostId: HOST_ID, name: "studio", online: true, thisComputer: true }] };
  },
  "relay/check": () => {
    if (state.noCheck) throw new Error("Method not found");
    if (state.relay && state.remote && state.registered && state.connects)
      return { roundTripMs: 42, diagnostics: "Result: passed" };
    return state.remote
      ? { failed: "relay", problem: "Couldn't reach Parallax Relay.", fix: "Check the internet.", diagnostics: "Result: failed" }
      : { failed: "listener", problem: "The listener is off.", fix: "Run plx connect.", diagnostics: "Result: failed" };
  },
  "relay/id": () => ({ hostId: HOST_ID }),
  "relay/remove": ({ token }) => {
    if (token !== "good-token") throw new Error("The relay refused the sign-in.");
    state.registered = false;
    return { hosts: [] };
  },
  "access/setupCode": () => {
    if (!state.remote) throw new Error("Turn on Reach from anywhere first.");
    codes++;
    setupApproved = undefined;
    changed();
    if (state.joinsInMs !== undefined && codes === 1) {
      if (state.joinsInMs) setTimeout(join, state.joinsInMs);
      else join();
    }
    if (state.asks) {
      // A device's request waits, and then, as its own Allow or a typed code does, it joins.
      setTimeout(() => {
        state.pending = state.asks;
        changed();
      }, 10);
      setTimeout(() => {
        state.pending = undefined;
        setupApproved = state.joins;
        changed();
      }, state.pairInMs);
    } else if (codes === state.pairAfterCodes)
      setTimeout(() => {
        setupApproved = "MacBook Air";
        changed();
      }, state.pairInMs);
    return { code: `48291${codes}`, expiresAt: new Date(Date.now() + state.expiresInMs).toISOString() };
  },
  "access/get": ({ after }) => {
    if (after === undefined || after !== version) return access();
    return new Promise((resolve) => waiters.push(() => resolve(access())));
  },
  "access/prove": ({ idToken }) => {
    if (idToken !== "good-id") throw new Error("That proof is another account's.");
    state.proven = true;
    changed();
    return access();
  },
  "access/signOut": () => access(),
  "access/approve": () => {
    state.pending = undefined;
    changed();
    return access();
  },
  "access/deny": () => {
    state.pending = undefined;
    changed();
    return access();
  },
};

// No test needs one this long. One left open by a test that fails would keep that test's process, and
// so node --test, from ever ending.
setTimeout(() => process.exit(1), 30_000).unref();

/** @type {NodeJS.Timeout | undefined} */
let idle;
const quiet = () => {
  clearTimeout(idle);
  if (state.idleMs !== undefined) idle = setTimeout(() => process.exit(0), state.idleMs);
};
quiet();

let buffered = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  quiet();
  const lines = (buffered + chunk).split("\n");
  buffered = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const { id, method, params } = JSON.parse(line);
    if (process.env["FAKE_PLXD_LOG"]) appendFileSync(process.env["FAKE_PLXD_LOG"], `${JSON.stringify({ method, params })}\n`);
    if (method === state.silent) continue;
    const handler = methods[method];
    const reply = (/** @type {object} */ body) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
    if (!handler) {
      reply({ error: { code: -32601, message: `no method ${method}` } });
      continue;
    }
    Promise.resolve()
      .then(() => handler(params))
      .then(
        (result) => reply({ result }),
        (error) => reply({ error: { code: -32602, message: error.message } }),
      );
  }
});
process.stdin.on("end", () => process.exit(0));
