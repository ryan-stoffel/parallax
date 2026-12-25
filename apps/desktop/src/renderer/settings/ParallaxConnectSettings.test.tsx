// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { DeviceHost, ParallaxBridge, Profile } from "../../preload/bridge";
import { useLocalAccess } from "./LanSettings";
import { SettingsNav } from "../Sidebar";
import { ConnectAfterSignIn, ParallaxConnectSettings } from "./ParallaxConnectSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
  this.dispatchEvent(new Event("close"));
};

let root: Root;
let hear: Parameters<ParallaxBridge["onConnectionState"]>[0];
const register = vi.fn(async (): Promise<string | undefined> => undefined);
const discover = vi.fn(async () => {});
const settings = { remote: false, relay: true, agentWork: false };
const listeners = new Set<(p: Profile | null) => void>();
const account = { name: "Ryan", firstName: "Ryan", lastName: "", email: "ryan@example.com" };
let profile: Profile | null;
let devices: DeviceHost[];
let holdSessions: Promise<void> | undefined;
let relayOnline: boolean;
const request = vi.fn(async (_host: string, method: string, params: Partial<typeof settings>) => {
  if (method === "host/settings/set") Object.assign(settings, params);
  if (method === "remote/sessions" && holdSessions) await holdSessions;
  return {
    result:
      method === "remote/sessions"
        ? {
            sessions: [],
            listening: settings.remote,
            relay: { connected: settings.relay && relayOnline },
          }
        : { ...settings },
  };
});
const writes = () => request.mock.calls.filter(([, method]) => method === "host/settings/set");

beforeEach(() => {
  vi.clearAllMocks();
  holdSessions = undefined;
  relayOnline = true;
  settings.remote = false;
  settings.relay = true;
  settings.agentWork = false;
  profile = account;
  devices = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
  window.parallax = {
    onProfile: (listener) => {
      listener(profile);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLocalName: (listener) => (listener("MacBook"), () => {}),
    request: request as unknown as ParallaxBridge["request"],
    registerRelay: register,
    connectionState: async () => ({
      status: "connected",
      capabilities: { agentWork: {} },
      plxd: "1",
      protocol: 1,
    }),
    onConnectionState: (listener) => ((hear = listener), () => {}),
    relayHosts: async () => [],
    discoverAccount: discover,
    onDevices: (listener) => (listener(devices), () => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const click = (name: string) =>
  act(async () => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!
      .click();
  });
const show = async () => {
  await act(async () => root.render(<ParallaxConnectSettings onComputers={() => {}} />));
  await click("Parallax Connect");
};

test("relay notifications alone don't publish the listener, and cancelling changes nothing", async () => {
  await show();
  expect(document.querySelector("dialog[open]")).toBeTruthy();
  await click("Not now");
  expect(register).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
});

test("a notifications-only relay can be turned off without publishing or opening setup", async () => {
  await act(async () => root.render(<ParallaxConnectSettings onComputers={() => {}} />));
  await click("Turn off");
  expect(writes()).toEqual([["local", "host/settings/set", { relay: false }]]);
  expect(document.querySelector("dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("Turn off");
  expect(register).not.toHaveBeenCalled();
});

test("publication retries a failed registration, preserves agent permissions and discovers computers", async () => {
  devices = [
    {
      id: "account:mini",
      name: "Mac mini",
      icon: "server",
      detected: "server",
      hostName: "mini",
      enabled: true,
    },
  ];
  register.mockResolvedValueOnce("Unavailable");
  await show();
  await click("Continue");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Unavailable");
  expect(writes()).toEqual([]);
  await click("Continue");
  expect(writes()).toEqual([["local", "host/settings/set", { relay: true, remote: true }]]);
  expect(discover).toHaveBeenCalledOnce();
  expect(document.querySelector("dialog")?.textContent).toContain("Mac mini");
  await click("Done");
  expect(document.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  await click("Parallax Connect");
  expect(settings).toEqual({ relay: false, remote: true, agentWork: false });
});

test("an existing account gets no launch prompt, a fresh sign-in offers setup once", async () => {
  await act(async () => root.render(<ConnectAfterSignIn onboarding={false} />));
  expect(document.querySelector("dialog")).toBeNull();
  const change = async (next: Profile | null) =>
    act(async () => {
      profile = next;
      for (const listener of listeners) listener(next);
    });
  await change(null);
  await change(account);
  expect(document.querySelector("dialog[open]")).toBeTruthy();
  await click("Not now");
  await change({ ...account });
  expect(document.querySelector("dialog")).toBeNull();
  expect(writes()).toEqual([]);
});

test("discovery without publication leaves the listener and agent access unchanged", async () => {
  await show();
  await click("Publish this computer");
  await click("Continue");
  expect(discover).toHaveBeenCalledOnce();
  expect(register).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
  expect(document.querySelector("dialog")?.textContent).not.toContain("Show setup code");
});

test("Connect appears before Computers when available and disappears from search on sign-out", async () => {
  const onSection = vi.fn();
  const render = (showConnect: boolean) =>
    act(() =>
      root.render(
        <SettingsNav section="connections" onSection={onSection} showConnect={showConnect} />,
      ),
    );
  render(false);
  expect(document.body.textContent).not.toContain("Parallax Connect");
  render(true);
  const entries = [...document.querySelectorAll("button")].map((b) => b.textContent);
  expect(entries.indexOf("Parallax Connect")).toBeGreaterThan(-1);
  expect(entries.indexOf("Parallax Connect") + 1).toBe(entries.indexOf("Computers"));
  const input = document.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "Parallax Connect",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = () =>
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  enter();
  expect(onSection.mock.calls.at(-1)?.[0]).toBe("parallaxConnect");
  render(false);
  onSection.mockClear();
  enter();
  expect(onSection.mock.calls.at(-1)?.[0]).not.toBe("parallaxConnect");
});

test("publication updates another open settings page and closing the code returns to discovery", async () => {
  function UnderlyingPage() {
    const access = useLocalAccess();
    return <output>{access.on ? "Listening" : "Off"}</output>;
  }
  window.parallax.showSetupCode = async () => "Unavailable";
  window.parallax.onSetupApproved = () => () => {};
  await act(async () =>
    root.render(
      <>
        <UnderlyingPage />
        <ParallaxConnectSettings onComputers={() => {}} />
      </>,
    ),
  );
  expect(document.querySelector("output")?.textContent).toBe("Off");
  await click("Parallax Connect");
  await click("Continue");
  expect(document.querySelector("output")?.textContent).toBe("Listening");
  await click("Show setup code");
  const dialogs = document.querySelectorAll("dialog[open]");
  expect(dialogs).toHaveLength(2);
  act(() => (dialogs[1] as HTMLDialogElement).close());
  expect(document.querySelector("dialog[open]")?.textContent).toContain("Your computers");
  await click("Done");
  expect(document.querySelector("dialog")).toBeNull();
});

const statuses = () => [...document.querySelectorAll('[role="status"]')].map((e) => e.textContent);

test("the page and discovery follow a relay drop and recovery while local plxd stays up", async () => {
  vi.useFakeTimers();
  await show();
  await click("Continue");
  expect(statuses()).toEqual(["Connected", "Connected"]);
  relayOnline = false;
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(statuses()).toEqual(["Connecting…", "Connecting…"]);
  relayOnline = true;
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(statuses()).toEqual(["Connected", "Connected"]);
});

test("losing plxd clears both published statuses immediately, including in discovery", async () => {
  await show();
  await click("Continue");
  expect(statuses()).toEqual(["Connected", "Connected"]);
  act(() => hear("local", { status: "connecting" }));
  expect(statuses()).toEqual(["Not connected", "Not connected"]);
  await click("Done");
  expect(
    document.querySelector<HTMLButtonElement>('[aria-label="Parallax Connect"]')?.disabled,
  ).toBe(true);
});

test("a disconnect while registering cancels publication and blocks retry until reconnect", async () => {
  let finish!: () => void;
  register.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(undefined);
      }),
  );
  await show();
  await click("Continue");
  act(() => hear("local", { status: "connecting" }));
  await act(async () => finish());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Not connected");
  await click("Continue");
  expect(register).toHaveBeenCalledOnce();
  expect(writes()).toEqual([]);
});

test("a previous connection's delayed session response cannot mark the new listener connected", async () => {
  function Refresh() {
    const access = useLocalAccess();
    return <button onClick={access.reload}>Refresh</button>;
  }
  settings.remote = true;
  await act(async () =>
    root.render(
      <>
        <Refresh />
        <ParallaxConnectSettings onComputers={() => {}} />
      </>,
    ),
  );
  const shown = () => document.querySelector('[role="status"]')?.textContent;
  expect(shown()).toBe("Connected");
  let finishOld!: () => void;
  holdSessions = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  await click("Refresh");
  act(() => hear("local", { status: "connecting" }));
  expect(shown()).toBe("Not connected");
  let finishNew!: () => void;
  holdSessions = new Promise<void>((resolve) => {
    finishNew = resolve;
  });
  await act(async () => hear("local", await window.parallax.connectionState("local")));
  expect(shown()).toBe("Connecting…");
  await act(async () => finishOld());
  expect(shown()).toBe("Connecting…");
  await act(async () => finishNew());
  expect(shown()).toBe("Connected");
});
