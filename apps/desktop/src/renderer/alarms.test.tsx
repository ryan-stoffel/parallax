// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, DeviceHost, ParallaxBridge, Profile } from "../preload/bridge";
import type { RelayHost } from "../protocol/generated/protocol";
import {
  useAccountAlarms,
  useConnectionAlarms,
  useFinishSignInNotice,
  useGuestAlarms,
  useRelayCapNotices,
} from "./alarms";
import type { Host } from "./hosts";
import { Notifications } from "./notifications";
import { RECONNECT_GRACE_MS } from "./reconnectGrace";
import type { HostThreads } from "./Sidebar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLElement.prototype.showPopover = () => {};

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const hosts: Host[] = [
  { id: "account:Q2s9vX1k7d0b8Lr4mT6pWc3eYh5uNz2aFgJ_iK-oPqR", name: "mac-mini" },
  { id: "lan:studio", name: "studio" },
];

function Alarms() {
  useConnectionAlarms(hosts);
  return <Notifications />;
}

test("a drop raises no notice until its grace ends, and none at all if it reconnects in time", async () => {
  vi.useFakeTimers();
  try {
    const connected: ConnectionState = {
      status: "connected",
      plxd: "1",
      protocol: 1,
      capabilities: {},
    };
    const down: ConnectionState = {
      status: "failed",
      error: { reason: "exited", message: "gone" },
      retrying: true,
    };
    let changed: (hostId: string, state: ConnectionState) => void = () => {};
    const parallax: Partial<ParallaxBridge> = {
      connectionState: async () => connected,
      onConnectionState: (listener) => ((changed = listener), () => {}),
      onDevices: () => () => {},
    };
    Object.assign(window, { parallax });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Alarms />));
    const studio = hosts[1]!.id;

    await act(async () => changed(studio, down));
    await act(async () => void vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1));
    expect(document.body.textContent).not.toContain("Lost connection");
    await act(async () => changed(studio, connected));
    await act(async () => void vi.advanceTimersByTime(RECONNECT_GRACE_MS));
    expect(document.body.textContent).not.toContain("Lost connection");
    expect(document.body.textContent).not.toContain("Reconnected");

    await act(async () => changed(studio, down));
    await act(async () => void vi.advanceTimersByTime(RECONNECT_GRACE_MS));
    expect(document.body.textContent).toContain("Lost connection to studio");
    await act(async () => changed(studio, connected));
    expect(document.body.textContent).toContain("Reconnected to studio");
  } finally {
    vi.useRealTimers();
  }
});

test("a restart for an update raises no notice unless it isn't back in time", async () => {
  const connected: ConnectionState = {
    status: "connected",
    plxd: "1",
    protocol: 1,
    capabilities: {},
  };
  const down: ConnectionState = {
    status: "failed",
    error: { reason: "exited", message: "gone" },
    retrying: true,
  };
  let changed: (hostId: string, state: ConnectionState) => void = () => {};
  let devices: (devices: DeviceHost[]) => void = () => {};
  const parallax: Partial<ParallaxBridge> = {
    connectionState: async () => connected,
    onConnectionState: (listener) => ((changed = listener), () => {}),
    onDevices: (listener) => ((devices = listener), () => {}),
  };
  Object.assign(window, { parallax });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Alarms />));
  const mini = hosts[0]!.id;

  await act(async () => changed(mini, { ...down, updating: true }));
  await act(async () => changed(mini, connected));
  expect(document.body.textContent).not.toContain("Lost connection to mac-mini");
  expect(document.body.textContent).not.toContain("Reconnected to mac-mini");

  await act(async () => changed(mini, { ...down, updating: true }));
  await act(async () => changed(mini, down));
  expect(document.body.textContent).toContain("Lost connection to mac-mini");
  expect(document.body.textContent).toContain("Reconnecting…");

  // Once Parallax Connect lists it as offline, the notice says what its card says.
  await act(async () =>
    devices([{ id: mini, name: "mac-mini", enabled: true, offline: true } as DeviceHost]),
  );
  expect(document.body.textContent).toContain(
    "mac-mini may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
  );
  expect(document.body.textContent).not.toContain("Reconnecting…");
});

test("an account computer refused for want of a session raises no error, and another host's refusal does", async () => {
  let changed: (hostId: string, state: ConnectionState) => void = () => {};
  const parallax: Partial<ParallaxBridge> = {
    connectionState: async () => ({ status: "connecting" }),
    onConnectionState: (listener) => ((changed = listener), () => {}),
    onDevices: () => () => {},
  };
  Object.assign(window, { parallax });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Alarms />));

  const attempt = { id: "f4092b4cdb1cc945", stage: "access", reason: "notApproved" } as const;
  const refused = (message: string): ConnectionState => ({
    status: "failed",
    error: { reason: "refused", message, attempt },
    retrying: false,
  });
  await act(async () =>
    changed(hosts[0]!.id, refused("mac-mini hasn't let this computer in yet.")),
  );
  expect(document.body.textContent).not.toContain("Couldn't connect to mac-mini");
  await act(async () =>
    changed(hosts[1]!.id, refused("studio doesn't know this computer anymore.")),
  );
  expect(document.body.textContent).toContain("Couldn't connect to studio");
  expect(document.body.textContent).toContain("studio doesn't know this computer anymore.");
});

test("a computer's relay cap warns at 80%, says so again past it, and goes when it resets", async () => {
  let listed: (hosts: RelayHost[]) => void = () => {};
  const parallax: Partial<ParallaxBridge> = {
    onRelayUsage: (listener) => ((listed = listener), () => {}),
  };
  Object.assign(window, { parallax });
  function CapAlarms() {
    useRelayCapNotices();
    return <Notifications />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<CapAlarms />));

  const limit = 2 * 1024 ** 3;
  const box = (bytes: number): RelayHost => ({
    hostId: "box",
    name: "box",
    online: true,
    thisComputer: false,
    usage: { bytes, limit, resetsAt: Date.UTC(2026, 10, 6) },
  });
  const text = () => document.body.textContent;

  await act(async () => listed([box(limit * 0.5)]));
  expect(text()).not.toContain("daily Parallax Connect limit");
  await act(async () => listed([box(limit * 0.82)]));
  expect(text()).toContain("box is near its daily Parallax Connect limit");
  expect(text()).toContain("used 82%");
  await act(async () => listed([box(limit * 0.9)]));
  expect(text()).toContain("used 90%");
  await act(async () => listed([box(limit + 1)]));
  expect(text()).toContain("box reached its daily Parallax Connect limit");
  expect(text()).toContain("still works over the LAN");
  expect(text()).not.toContain("is near its");
  await act(async () => listed([box(0)]));
  expect(text()).not.toContain("daily Parallax Connect limit");
});

test("a guest's message is news once, by its thread's name, until none of the thread's wait", async () => {
  Object.assign(window, { parallax: {} });
  const opened = vi.fn();
  const threads = [{ id: "t1" }, { id: "t2", archived: true }, { id: "t3" }];
  const titles = { t1: "Fix the build", t2: "Old", t3: "On screen" };
  function Guests({ guests }: { guests?: Record<string, string[]> }) {
    const view = { state: { threads, titles, guests } };
    useGuestAlarms([{ host: hosts[1], view }] as unknown as HostThreads[], opened, [
      "lan:studio/t3",
    ]);
    return <Notifications />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (guests?: Record<string, string[]>) =>
    act(async () => root!.render(<Guests guests={guests} />));
  const said = () => document.body.textContent;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);

  // One already waiting when the computer first answers isn't news.
  await show();
  await show({ t1: ["m1"] });
  expect(said()).not.toContain("A guest suggested a message");
  // Neither is one on an archived thread, or on the one on screen.
  await show({ t1: ["m1"], t2: ["m2"], t3: ["m3"] });
  expect(said()).not.toContain("A guest suggested a message");

  await show({ t1: ["m1", "m4"] });
  expect(said()).toContain("A guest suggested a message");
  expect(said()).toContain("Fix the build");
  await show({ t1: ["m4"] });
  expect(said()).toContain("A guest suggested a message");
  await show({});
  expect(said()).not.toContain("A guest suggested a message");

  await show({ t1: ["m5"] });
  const open = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Open thread",
  );
  await act(async () => open!.click());
  expect(opened).toHaveBeenCalledWith("lan:studio", "t1");
});

test("the finish sign-in notice stays away while the open page offers it, and signing in is no news during first run", async () => {
  const listeners: ((profile: Profile | null) => void)[] = [];
  const profiled = (profile: Profile | null) => listeners.forEach((listener) => listener(profile));
  const parallax: Partial<ParallaxBridge> = {
    onProfile: (listener) => (listeners.push(listener), () => {}),
    accountMoved: async () => false,
    onDevices: (listener) => (
      listener([{ id: "account:b", name: "mini", enabled: true } as DeviceHost]),
      () => {}
    ),
  };
  Object.assign(window, { parallax });
  function Notices({ covered, welcoming }: { covered: boolean; welcoming: boolean }) {
    useFinishSignInNotice(covered);
    useAccountAlarms(welcoming);
    return <Notifications />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (covered: boolean, welcoming: boolean) =>
    act(async () => root!.render(<Notices covered={covered} welcoming={welcoming} />));
  await show(true, true);
  await act(async () => profiled(null));
  await act(async () => profiled({ name: "Ada", unfinished: true } as Profile));
  expect(document.body.textContent).not.toContain("Signed in to Parallax");
  expect(document.body.textContent).not.toContain("Finish signing in");

  await show(false, false);
  expect(document.body.textContent).toContain("Finish signing in");
  await show(true, false);
  expect(document.body.textContent).not.toContain("Finish signing in");
});
