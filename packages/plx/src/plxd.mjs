// @ts-check
// A JSON-RPC connection to the running plxd over `plxd attach`'s stdio, which is plxd's trusted
// local connection, as `doctor` and the app use it. Requests may overlap, so `access/get` can wait
// for a change while another request goes out. plxd closes a connection that sends nothing for
// 90 s, so an open one sends `host/health` every 30 s, as the editor does, to outlast a long wait.

import { readFileSync } from "node:fs";

/** plx's version, for `initialize`. */
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/**
 * @typedef {object} Plxd
 * @property {(method: string, params?: object) => Promise<any>} call Sends a request and resolves
 *   to its result, or rejects with plxd's error message.
 * @property {() => void} close Ends `plxd attach`.
 * @property {string} [version] The release that the running plxd is, as `initialize` answers.
 * @property {Promise<any>} [subscribed] With `subscribe`, `events/subscribe`'s answer.
 */

/** How often an open connection sends `host/health`, well under plxd's 90 s idle limit. */
const KEEPALIVE_MS = 30_000;

/** How long after `plxd attach` exits to wait for the last of its stderr. */
const STDERR_WAIT_MS = 100;

/**
 * Speaks JSON-RPC with `child`, a `plxd attach`, and sends `initialize` first. Resolves once plxd
 * answered it.
 * @param {import("node:child_process").ChildProcess} child
 * @param {{ keepaliveMs?: number, signal?: AbortSignal, subscribe?: object }} [options] `keepaliveMs`
 *   is shorter in tests. `signal` ends `plxd attach` for a plxd that takes too long. `subscribe` sends
 *   `events/subscribe` with these params right behind `initialize`, as the apps do (PLX-1480): plxd
 *   reads them in order and refuses it if `initialize` fails.
 * @returns {Promise<Plxd>}
 */
export async function attach(child, { keepaliveMs = KEEPALIVE_MS, signal, subscribe } = {}) {
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
  const waiting = new Map();
  let next = 1;
  /** @type {Error | undefined} */
  let ended;
  /** @type {NodeJS.Timeout | undefined} */
  let keepalive;
  const end = (/** @type {Error} */ error) => {
    clearInterval(keepalive);
    ended ??= error;
    for (const { reject } of waiting.values()) reject(ended);
    waiting.clear();
  };
  child.once("error", (error) => end(new Error(`Couldn't start plxd: ${error.message}`)));
  // `plxd attach` says why it stopped on stderr, which can arrive just after its exit.
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (/** @type {string} */ chunk) => (said = (said + chunk).slice(-2000)));
  child.once("exit", () => {
    setTimeout(() => {
      const why = said.trim().split("\n").pop()?.replace(/^plxd attach: /, "").trim();
      end(new Error(why ? `plxd stopped answering: ${why}` : "plxd stopped answering."));
    }, STDERR_WAIT_MS);
  });
  child.stdin?.on("error", () => {});
  const close = () => {
    clearInterval(keepalive);
    child.stdin?.end();
    child.stderr?.destroy();
    child.kill();
  };
  signal?.addEventListener("abort", () => {
    close();
    end(new Error("plxd didn't answer in time."));
  });

  let pending = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (/** @type {string} */ chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      /** @type {{ id?: unknown, result?: unknown, error?: { message?: string } }} */
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const request = typeof message.id === "number" ? waiting.get(message.id) : undefined;
      if (!request) continue;
      waiting.delete(/** @type {number} */ (message.id));
      if (message.error) request.reject(new Error(message.error.message ?? "plxd refused the request."));
      else request.resolve(message.result);
    }
  });

  /** @type {Plxd["call"]} */
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ended);
      const id = next++;
      waiting.set(id, { resolve, reject });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const initialized = call("initialize", { protocol: { min: 1, max: 1 }, client: { name: "plx", version: VERSION }, capabilities: {} });
  const subscribed = subscribe && call("events/subscribe", subscribe);
  // Rejected with `initialize` when that fails, which already reports why.
  subscribed?.catch(() => {});
  let version;
  try {
    version = (await initialized)?.plxd;
  } catch (error) {
    child.kill();
    throw error;
  }
  if (!ended) keepalive = setInterval(() => call("host/health").catch(() => {}), keepaliveMs).unref();
  return {
    call,
    version,
    ...(subscribed && { subscribed }),
    close,
  };
}
