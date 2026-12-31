import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";

import { app, ipcMain, session, type Session, type WebContents } from "electron";

import type { LocalhostState } from "../preload/bridge";
import type { Connection } from "./connection";
import { startProxy } from "./localhostProxy";
import { LocalhostTunnel, PortError } from "./localhostTunnel";

// Another computer's localhost sites, in the side panel's browser (PLX-1993, 0117). Each computer's
// have a browser session of their own, whose only way out is a proxy here that takes loopback to
// that computer. So a page's address is still `http://localhost:5173`, and two computers' never
// share a cookie.

type Computer = {
  tunnel: LocalhostTunnel;
  /** The session for its sites, by partition, once it goes through the proxy. */
  partition?: Promise<string>;
};

const computers = new Map<string, Computer>();
/** Who each proxy knows, by its port. */
const logins = new Map<number, [user: string, password: string]>();
/** The sessions whose loopback addresses are another computer's, by partition. */
const sessions = new Map<string, Session>();

let connectionTo: (hostId: string) => Connection | undefined = () => undefined;

function computer(hostId: string): Computer {
  let found = computers.get(hostId);
  if (!found) {
    const tunnel = new LocalhostTunnel(() => connectionTo(hostId));
    computers.set(hostId, (found = { tunnel }));
  }
  return found;
}

/** The computer's own connection took another route, so its sites' next connections do too. */
export const localhostMoved = (hostId: string) => computers.get(hostId)?.tunnel.moved();

/** Whether a webview may use `partition`: only one this made, after its proxy was set. */
export const isLocalhostPartition = (partition: unknown): partition is string =>
  typeof partition === "string" && sessions.has(partition);

/** Whether `contents` shows another computer's localhost site, in a session of its own. */
export const showsLocalhost = (contents: WebContents) =>
  [...sessions.values()].includes(contents.session);

/** The names of the sessions' folders in userData's Partitions, from earlier runs too. */
export function localhostPartitions(): string[] {
  try {
    return readdirSync(path.join(app.getPath("userData"), "Partitions")).filter((name) =>
      name.startsWith("localhost-"),
    );
  } catch {
    return [];
  }
}

async function prepare(hostId: string, setUp: (ses: Session) => void): Promise<string> {
  const { tunnel } = computer(hostId);
  // The same each time, so its sites stay signed in.
  const name = createHash("sha256").update(hostId).digest("hex").slice(0, 16);
  const partition = `persist:localhost-${name}`;
  const ses = session.fromPartition(partition);
  setUp(ses);
  const resolve = async (name: string) =>
    (await ses.resolveHost(name)).endpoints.map(({ address }) => address);
  const login: [string, string] = ["parallax", randomUUID()];
  const { port } = await startProxy((to) => tunnel.open(to), resolve, login.join(":"));
  logins.set(port, login);
  // Chromium leaves loopback out of any proxy unless told not to.
  await ses.setProxy({
    proxyRules: `http://127.0.0.1:${port}`,
    proxyBypassRules: "<-loopback>",
  });
  sessions.set(partition, ses);
  return partition;
}

/** Whether `port` of the computer answers now, or why not. */
async function look(hostId: string, port: number): Promise<LocalhostState> {
  try {
    (await computer(hostId).tunnel.open(port)).destroy();
    return "open";
  } catch (error) {
    return error instanceof PortError ? error.state : "offline";
  }
}

/**
 * Serves the renderer's `localhost*` calls. `connection` is a host's own connection, for a computer
 * other than this one, and `setUp` readies a session as the side panel's browser's is.
 */
export function startLocalhost(
  connection: (hostId: string) => Connection | undefined,
  setUp: (ses: Session) => void,
): void {
  connectionTo = connection;
  // A proxy's login, asked for once per session. Only for the proxies here: a page can't have one
  // sent to a server of its own.
  app.on("login", (event, _contents, _details, { isProxy, host, port }, answer) => {
    const login = isProxy && host === "127.0.0.1" ? logins.get(port) : undefined;
    if (!login) return;
    event.preventDefault();
    answer(...login);
  });
  const known = (hostId: unknown): hostId is string =>
    typeof hostId === "string" && !!connection(hostId);
  ipcMain.handle("parallax:localhostPartition", (_event, hostId: unknown) => {
    if (!known(hostId)) return undefined;
    const it = computer(hostId);
    it.partition ??= prepare(hostId, setUp).catch((error: unknown) => {
      it.partition = undefined;
      throw error;
    });
    return it.partition;
  });
  ipcMain.handle("parallax:localhostState", (_event, hostId: unknown, port: unknown) =>
    known(hostId) && Number.isInteger(port) ? look(hostId, port as number) : "offline",
  );
}
