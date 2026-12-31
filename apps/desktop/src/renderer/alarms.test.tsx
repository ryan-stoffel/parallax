// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, JoinedDevice, ParallaxBridge } from "../preload/bridge";
import type { RelayHost } from "../protocol/generated/protocol";
import {
  useConnectionAlarms,
  useGuestAlarms,
  useJoinedNotices,
  useRelayCapNotices,
} from "./alarms";
import type { Host } from "./hosts";
import { NOTICE_MS, Notifications } from "./notifications";
import { RECONNECT_GRACE_MS } from "./reconnectGrace";
import type { HostThreads } from "./Sidebar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLElement.prototype.showPopover = () => {};

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
  const parallax: Partial<ParallaxBridge> = {
    connectionState: async () => connected,
    onConnectionState: (listener) => ((changed = listener), () => {}),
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
});

test("an account computer refused for want of a session raises no error, and another host's refusal does", async () => {
  let changed: (hostId: string, state: ConnectionState) => void = () => {};
  const parallax: Partial<ParallaxBridge> = {
    connectionState: async () => ({ status: "connecting" }),
    onConnectionState: (listener) => ((changed = listener), () => {}),
  };
  Object.assign(window, { parallax });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Alarms />));

  const refused = (message: string): ConnectionState => ({
    status: "failed",
    error: { reason: "refused", message },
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

/** The window with `useJoinedNotices`, unfocused, so what's told of outside it goes to `alerts`. */
async function joinedNotices() {
  let listener: (devices: JoinedDevice[]) => void = () => {};
  const closeJoined = vi.fn(async () => {});
  const removeJoined = vi.fn<ParallaxBridge["removeJoined"]>(async () => "mini can't be reached");
  Object.assign(window, {
    parallax: {
      onDeviceJoined: (each) => ((listener = each), () => {}),
      closeJoined,
      removeJoined,
    } satisfies Partial<ParallaxBridge>,
  });
  function Joined() {
    useJoinedNotices();
    return <Notifications />;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<Joined />));
  const alerts: string[] = [];
  vi.stubGlobal(
    "Notification",
    class {
      constructor(title: string) {
        alerts.push(title);
      }
    },
  );
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label || b.getAttribute("aria-label") === label,
    );
  return {
    tell: (devices: JoinedDevice[]) => listener(devices),
    closeJoined,
    removeJoined,
    alerts,
    text: () => document.body.textContent,
    button,
    press: (label: string) => act(async () => button(label)!.click()),
  };
}

test("a device that joined by itself is told of until the user closes it or removes the device", async () => {
  vi.useFakeTimers();
  const { tell, closeJoined, removeJoined, alerts, text, button, press } = await joinedNotices();
  const phone = { id: "phone", name: "iPhone", host: "mini" };
  const pad = { id: "pad", name: "iPad", host: "mini" };
  const read = () => vi.advanceTimersByTime(500);

  // One notice for all of them. A newer device never takes the open one's place under the pointer,
  // whatever comes first by then. It's told of at once outside the window, and here once the open
  // one is closed.
  await act(async () => tell([pad]));
  await act(async () => tell([phone, pad]));
  await act(async () => tell([phone, pad]));
  expect(alerts).toEqual(["iPad joined mini", "iPhone joined mini"]);
  expect(text()).toContain("iPad joined mini");
  expect(text()).not.toContain("iPhone");
  expect(closeJoined).not.toHaveBeenCalled();
  read();
  await press("Close");
  expect(closeJoined.mock.calls).toEqual([[["pad"]]]);
  await act(async () => tell([phone]));
  expect(text()).toContain("iPhone joined mini");
  // A second click on the one before closes nothing, and removes nothing.
  await press("Close");
  await press("Remove");
  expect(text()).toContain("iPhone joined mini");
  expect(closeJoined).toHaveBeenCalledOnce();
  expect(removeJoined).not.toHaveBeenCalled();
  read();

  // A device that couldn't be removed is still in, so its notice stays.
  await press("Remove");
  expect(removeJoined).toHaveBeenCalledWith("phone");
  expect(text()).toContain("mini can't be reached");
  expect(text()).toContain("iPhone joined mini");
  expect(closeJoined).toHaveBeenCalledOnce();

  // Removed, but not where nobody heard of that yet. It says so, and there's nothing left to press
  // but Close. Once each computer heard, it goes.
  removeJoined.mockImplementation(async () => {
    tell([{ ...phone, still: ["mini", "studio"] }]);
    return { unheard: [] };
  });
  read();
  await press("Remove");
  expect(text()).not.toContain("Removed iPhone");
  expect(text()).toContain("iPhone still has access");
  expect(text()).toContain("It can still use mini and studio until");
  expect(button("Remove")).toBeUndefined();
  await act(async () => tell([{ ...phone, still: ["studio"] }]));
  expect(text()).toContain("It can still use studio until");
  await act(async () => tell([]));
  expect(text()).not.toContain("iPhone still has access");

  // Out everywhere.
  removeJoined.mockImplementation(async () => (tell([]), { unheard: [] }));
  await act(async () => tell([pad]));
  read();
  await press("Remove");
  expect(text()).toContain("Removed iPadYour computers now ask you");
  expect(text()).not.toContain("iPad joined mini");
  await act(async () => vi.advanceTimersByTime(NOTICE_MS));

  // Out here, with two computers that didn't say. That doesn't wait for them.
  removeJoined.mockImplementation(async () => (tell([]), { unheard: ["mini", "studio"] }));
  await act(async () => tell([pad]));
  read();
  await press("Remove");
  expect(text()).toContain(
    "Removed iPad hereNot confirmed yet by mini and studio, so it may still have access there.",
  );
  await act(async () => vi.advanceTimersByTime(NOTICE_MS));
  expect(text()).not.toContain("iPad");
  vi.useRealTimers();
});

test("a removed device that a computer still lets in can be closed, however often it comes and goes", async () => {
  vi.useFakeTimers();
  const { tell, closeJoined, removeJoined, alerts, text, press } = await joinedNotices();
  const lost = { id: "lost", name: "", host: "studio", still: ["studio"] };
  const phone = { id: "phone", name: "iPhone", host: "mini" };
  const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

  // Only a device that joined is told of outside the window, also while it waits behind this one.
  await act(async () => tell([lost]));
  expect(text()).toContain("A removed device still has access");
  expect(alerts).toEqual([]);
  await act(async () => tell([]));
  await act(async () => tell([lost, phone]));
  expect(alerts).toEqual(["iPhone joined mini"]);

  for (let round = 0; round < 3; round++) {
    await wait(200);
    await act(async () => tell([]));
    await wait(200);
    await act(async () => tell([lost]));
  }
  await press("Close");
  expect(closeJoined.mock.calls).toEqual([[["lost"]]]);

  // The next one was on screen before. A second click still doesn't close it.
  await act(async () => tell([phone]));
  await wait(500);
  await act(async () => tell([]));
  await act(async () => tell([lost]));
  await press("Close");
  await act(async () => tell([phone]));
  await press("Close");
  expect(closeJoined).toHaveBeenCalledTimes(2);
  expect(text()).toContain("iPhone joined mini");
  await press("Remove");
  expect(removeJoined).not.toHaveBeenCalled();

  // Nor does a click meant for what the notice said before.
  await wait(500);
  await act(async () => tell([{ ...phone, still: ["mini"] }]));
  await press("Close");
  expect(closeJoined).toHaveBeenCalledTimes(2);
  await wait(500);
  await press("Close");
  expect(closeJoined).toHaveBeenLastCalledWith(["phone"]);

  // The same after Remove.
  await act(async () => tell([{ id: "pad", name: "iPad", host: "mini" }]));
  await wait(500);
  await press("Remove");
  await act(async () => tell([lost]));
  await press("Close");
  expect(closeJoined).toHaveBeenCalledTimes(3);
  vi.useRealTimers();
});
