// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { DeviceHost, ParallaxBridge } from "../preload/bridge";
import { Onboarding } from "./Onboarding";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
let root: Root;
const dev = (name: string, access?: DeviceHost["access"]): DeviceHost => ({
  id: `account:${name}`,
  name,
  icon: "server",
  detected: "server",
  hostName: name,
  enabled: true,
  ...(access && { access }),
});
const settings = { remote: true, relay: true, requireApproval: false };
let devices: DeviceHost[] = [];
/** The ids of the computers this app is connected to. */
let connected: string[] = [];
const base = () =>
  ({
    platform: "darwin",
    onLocalNetwork: () => () => {},
    onDeviceJoined: () => () => {},
    onConnectNotice: () => () => {},
    onProfile: (l: (p: unknown) => void) => (
      l({ name: "R", firstName: "R", lastName: "", email: "r@example.com" }),
      () => {}
    ),
    onHosts: () => () => {},
    hosts: async () => [],
    onConnect: (l: (c: unknown) => void) => (l({ enabled: false }), () => {}),
    onProviders: () => () => {},
    onLocalName: (l: (n: string) => void) => (l("MacBook"), () => {}),
    request: vi.fn(async (_h: string, method: string) => ({
      result:
        method === "remote/sessions"
          ? { sessions: [], listening: true, relay: { connected: true } }
          : method === "host/settings/get"
            ? settings
            : {},
    })),
    connectionState: async (id: string) =>
      id === "local" || connected.includes(id)
        ? { status: "connected", capabilities: {}, plxd: "1", protocol: 1 }
        : { status: "failed", reason: "unreachable" },
    onConnectionState: () => () => {},
    onNotification: () => () => {},
    relayHosts: async () => [],
    discoverAccount: async () => {},
    onDevices: (l: (d: DeviceHost[]) => void) => (l(devices), () => {}),
    onAccessRequests: () => () => {},
    askAgain: vi.fn(async () => {}),
    enterSetupCode: vi.fn(async () => undefined),
  }) as unknown as ParallaxBridge;

beforeEach(() => {
  document.body.innerHTML = "";
  window.parallax = base();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => act(() => root.unmount()));

const show = async () => {
  await act(async () => root.render(<Onboarding onStart={() => {}} />));
  await act(async () => {});
  return document.querySelector("dialog")!.textContent!;
};
const ready = "Your other computers are ready.";

test("first launch says the other computers are ready only once they're connected", async () => {
  // One that's off and one that still needs a code: nothing to pick yet, and nothing to press.
  // The one that needs its code doesn't connect by itself, so nothing says it will.
  devices = [dev("asleep-box", { step: "offline" }), dev("old-box", { step: "needsCode" })];
  connected = [];
  let text = await show();
  expect(text).not.toContain("ready");
  expect(text).not.toContain("They connect by themselves");
  // The code's dialog opens by itself after first launch, so this list has no Enter code.
  expect([...document.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
    "Enter code",
  );
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));

  // Only computers that are off: those do connect by themselves.
  devices = [dev("asleep-box", { step: "offline" })];
  text = await show();
  expect(text).toContain("They connect by themselves once they're on and signed in.");
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));

  // One of two connected: only that one is ready.
  devices = [dev("studio"), dev("asleep-box", { step: "offline" })];
  connected = ["account:studio"];
  text = await show();
  expect(text).not.toContain(ready);
  expect(text).toContain("The connected ones are ready.");
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));

  devices = [dev("studio"), dev("mini")];
  connected = ["account:studio", "account:mini"];
  expect(await show()).toContain(ready);
});

test("first launch says Direct for a direct connection, and keeps the fast route's words short", async () => {
  devices = [
    { ...dev("studio"), route: "relay:studio", carried: "direct" },
    { ...dev("mini"), route: "relay:mini", carried: "udp" },
  ];
  connected = ["account:studio", "account:mini"];
  const text = await show();
  expect(text).toContain("Direct");
  expect(text).toContain("Through Parallax Connect");
  expect(text).not.toContain("Fast route");
});
