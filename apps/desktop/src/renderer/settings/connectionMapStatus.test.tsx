// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { DeviceHost, ParallaxBridge } from "../../preload/bridge";
import { ConnectionSettings } from "./ConnectionSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let over: Record<string, unknown> = {};
const bridge = () => {
  const known: Record<string, unknown> = {
    platform: "darwin",
    onProfile: (l: (p: unknown) => void) => (
      l({ name: "R", firstName: "R", lastName: "", email: "r@example.com" }),
      () => {}
    ),
    hosts: async () => [],
    onConnect: (l: (c: unknown) => void) => (l({ enabled: false, channel: "stable" }), () => {}),
    onLocalName: (l: (n: string) => void) => (l("MacBook"), () => {}),
    request: vi.fn(async (_h: string, method: string) => ({
      result:
        method === "remote/sessions"
          ? { sessions: [], listening: true, relay: { connected: true } }
          : method === "host/settings/get"
            ? { remote: true, relay: true, requireApproval: false }
            : {},
    })),
    connectionState: async (id: string) =>
      id === "local"
        ? { status: "connected", capabilities: {}, plxd: "1", protocol: 1 }
        : { status: "failed", error: { code: "unreachable", message: "no answer" } },
    relayHosts: async () => [],
    version: async () => "1",
    web: undefined,
    computers: undefined,
    ...over,
  };
  return new Proxy(known, {
    get: (o, k: string) =>
      k in o ? o[k] : k.startsWith("on") ? () => () => {} : vi.fn(async () => undefined),
  }) as unknown as ParallaxBridge;
};
beforeEach(() => {
  document.body.innerHTML = "";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => act(() => root.unmount()));
const box = (more: Partial<DeviceHost>): DeviceHost => ({
  id: "account:box",
  name: "build-box",
  icon: "server",
  detected: "server",
  hostName: "build-box",
  enabled: true,
  ...more,
});
const show = async () => {
  window.parallax = bridge();
  await act(async () => root.render(<ConnectionSettings />));
  await act(async () => {});
};

/** What the computer's card and its place on the connection map say. */
const cardText = () => document.querySelector('ul[aria-label="Computers"]')!.textContent!;
const mapText = () => document.querySelector('button[title="build-box"]')!.textContent!;

test("during an outage the map says what the card says, not that the computer is off", async () => {
  over = {
    onConnectNotice: (l: (n: string) => void) => (l("relay"), () => {}),
    onDevices: (l: (d: DeviceHost[]) => void) => (l([box({ offline: true })]), () => {}),
  };
  await show();
  expect(cardText()).toContain("Not connected");
  expect(mapText()).toContain("Not connected");
  expect(mapText()).not.toContain("Not reachable");
});

test("a computer that can't be reached says so on both, with what may be why", async () => {
  over = {
    onDevices: (l: (d: DeviceHost[]) => void) => (l([box({ offline: true })]), () => {}),
  };
  await show();
  expect(cardText()).toContain("Not reachable");
  expect(cardText()).toContain(
    "build-box may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
  );
  expect(mapText()).toContain("Not reachable");
  // The app can't tell which, so it doesn't pick one.
  expect(document.body.textContent).not.toContain("Offline or asleep");
});

test("with Parallax Connect off here, a connected computer says what works on both", async () => {
  over = {
    request: vi.fn(async (_h: string, method: string) => ({
      result:
        method === "remote/sessions"
          ? { sessions: [], listening: true, relay: { connected: false } }
          : { remote: true, relay: false, requireApproval: false },
    })),
    connectionState: async () => ({
      status: "connected",
      capabilities: {},
      plxd: "1",
      protocol: 1,
    }),
    onDevices: (l: (d: DeviceHost[]) => void) => (
      l([box({ route: "192.168.1.20:7000" })]),
      () => {}
    ),
  };
  await show();
  expect(cardText()).toContain("You can use it from here · Same network");
  expect(cardText()).toContain("build-box can reach this computer only on the same network.");
  expect(mapText()).toContain("Connected");
  expect(mapText()).not.toContain("You can use it");
  // Off cuts only the way in from other networks.
  expect(document.body.textContent).toContain(
    "can't reach MacBook from other networks until it's on. Ones already signed in still can on the same network.",
  );
});

test("a faster route shows on the card, and the map says Direct but keeps the fast route short", async () => {
  const up = { status: "connected", capabilities: {}, plxd: "1", protocol: 1 };
  const devices = (carried: "udp" | "direct") => ({
    connectionState: async () => up,
    onDevices: (l: (d: DeviceHost[]) => void) => (
      l([box({ route: "relay:box", routes: ["relay:box"], carried })]),
      () => {}
    ),
  });
  over = devices("direct");
  await show();
  expect(cardText()).toContain("Connected · Direct");
  expect(mapText()).toContain("Connected · Direct");
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));

  // The fast route's words don't fit the map's label, so it keeps the route's own.
  over = devices("udp");
  await show();
  expect(cardText()).toContain("Connected · Fast route through Parallax Connect");
  expect(mapText()).toContain("Connected · Through Parallax Connect");
});
