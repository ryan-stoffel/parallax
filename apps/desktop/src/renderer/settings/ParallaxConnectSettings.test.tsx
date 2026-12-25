// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { DeviceHost, ParallaxBridge, Profile } from "../../preload/bridge";
import { SettingsNav } from "../Sidebar";
import { ConnectCard, useLocalAccess } from "./LanSettings";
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
const settings = {
  remote: false,
  relay: true,
  agentWork: false,
  relayPush: true,
  relayWebhooks: false,
};
let supportsPublishing: boolean;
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
  settings.relayPush = true;
  settings.relayWebhooks = false;
  supportsPublishing = true;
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
      capabilities: { agentWork: {}, ...(supportsPublishing && { relayPublishing: {} }) },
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
    const target = document.querySelector("dialog[open]") ?? document;
    [...target.querySelectorAll("button")]
      .find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!
      .click();
  });
const show = async () => {
  await act(async () => root.render(<ParallaxConnectSettings onComputers={() => {}} />));
  await click("Publish this computer");
};

test("relay notifications alone don't publish the listener, and cancelling changes nothing", async () => {
  await show();
  expect(document.querySelector("dialog[open]")).toBeTruthy();
  await click("Publish agent activity");
  await click("Not now");
  expect(register).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
});

test("a notifications-only relay can be turned off without publishing or opening setup", async () => {
  await act(async () => root.render(<ParallaxConnectSettings onComputers={() => {}} />));
  expect(toggle("Publish this computer")?.getAttribute("aria-checked")).toBe("false");
  expect(toggle("Parallax Connect")).toBeNull();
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
  expect(settings).toMatchObject({ relay: false, remote: true, agentWork: false });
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
  await click("Publish this computer");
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

const comparing = (name: string): DeviceHost => ({
  id: "account:" + name,
  name,
  icon: "server",
  detected: "server",
  hostName: name,
  enabled: true,
  access: { step: "compare", code: "482913" },
});

test("Not now after choosing manual entry returns just that computer to comparison", async () => {
  devices = [comparing("Mini"), comparing("Studio")];
  await show();
  await click("Continue");
  await click("Type a code instead");
  const input = document.querySelector("input")!;
  expect(input).toBeTruthy();
  expect(document.activeElement).toBe(input);
  await click("Type a code instead");
  const second = document.querySelectorAll("input")[1];
  expect(second).toBeTruthy();
  expect(document.activeElement).toBe(second);
  await click("Not now");
  expect(document.querySelector("input")).toBe(second);
  expect(document.querySelector("dialog")?.textContent).toContain("Allow it only if Mini shows");
});

test("a late response to Allow does not cancel manual entry", async () => {
  devices = [comparing("Mini")];
  let finish!: () => void;
  window.parallax.answerCompare = () =>
    new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
  await show();
  await click("Continue");
  await click("Allow");
  await click("Type a code instead");
  const input = document.querySelector("input");
  expect(input).toBeTruthy();
  await act(async () => finish());
  expect(document.querySelector("input")).toBe(input);
});

test("a rejected code entered from comparison keeps the error and accepts a retry", async () => {
  const mini = comparing("Mini");
  devices = [mini];
  let broadcast!: Parameters<ParallaxBridge["onDevices"]>[0];
  window.parallax.onDevices = (listener) => {
    broadcast = listener;
    listener(devices);
    return () => {};
  };
  const error = "Code expired";
  let rejectCode!: () => void;
  const enter = vi.fn(async (_id: string, digits: string) => {
    broadcast([{ ...mini, access: { step: "pairing" } }]);
    if (digits === "111111") {
      await new Promise<void>((resolve) => {
        rejectCode = resolve;
      });
      broadcast([{ ...mini, access: { step: "needsCode", error } }]);
      return error;
    }
    broadcast([{ ...mini, access: undefined }]);
    return undefined;
  });
  window.parallax.enterSetupCode = enter;
  await show();
  await click("Continue");
  await click("Type a code instead");
  const input = document.querySelector("input")!;
  const submit = async (value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Connect");
  };
  await submit("111111");
  await click("Not now");
  expect(document.querySelector("input")).toBe(input);
  expect(input.disabled).toBe(true);
  await act(async () => rejectCode());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(error);
  expect(document.querySelector("input")).toBe(input);
  expect(input.value).toBe("");
  await submit("482913");
  expect(enter).toHaveBeenLastCalledWith(mini.id, "482913");
  expect(document.querySelector("input")).toBeNull();
});

test("activity opt-out takes effect before publication can start sending", async () => {
  await show();
  await click("Publish agent activity");
  register.mockImplementationOnce(async () => {
    expect(settings.relayPush).toBe(false);
    return undefined;
  });
  await click("Continue");
  expect(writes()).toEqual([
    ["local", "host/settings/set", { relayPush: false }],
    ["local", "host/settings/set", { relay: true, remote: true }],
  ]);
  expect(settings.agentWork).toBe(false);
  expect(settings.relayWebhooks).toBe(false);
});

test("a registration failure discloses the saved opt-out and refreshes Sharing", async () => {
  await act(async () =>
    root.render(
      <>
        <Sharing />
        <ParallaxConnectSettings onComputers={() => {}} />
      </>,
    ),
  );
  await click("Publish this computer");
  const option = document.querySelector<HTMLButtonElement>(
    'dialog [aria-label="Publish agent activity"]',
  )!;
  await act(async () => option.click());
  register.mockResolvedValueOnce("Unavailable");
  await click("Continue");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Unavailable");
  expect(statuses()).toContain("Saved · Publish agent activity · Off");
  await click("Not now");
  expect(settings.relayPush).toBe(false);
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("false");
});

test("a saved opt-out stays visible while reconnecting and waiting for fresh settings", async () => {
  const pending = Promise.withResolvers<undefined>();
  register.mockReturnValueOnce(pending.promise);
  await show();
  await click("Publish agent activity");
  await click("Continue");
  act(() => hear("local", { status: "connecting" }));
  await act(async () => pending.resolve(undefined));
  expect(statuses()).toContain("Saved · Publish agent activity · Off");
  const fresh = Promise.withResolvers<{ result: typeof settings }>();
  request.mockReturnValueOnce(fresh.promise);
  await act(async () => hear("local", await window.parallax.connectionState("local")));
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(statuses()).toContain("Saved · Publish agent activity · Off");
  expect(toggle("Publish agent activity")).toBeNull();
  await click("Continue");
  expect(register).toHaveBeenCalledOnce();
  await act(async () => fresh.resolve({ result: { ...settings } }));
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("false");
  expect(statuses()).toContain("Saved · Publish agent activity · Off");
  await click("Continue");
  expect(register).toHaveBeenCalledTimes(2);
  expect(statuses()).not.toContain("Saved · Publish agent activity · Off");
});

test("reconnection waits for an untouched activity choice before publishing", async () => {
  await show();
  act(() => hear("local", { status: "connecting" }));
  const fresh = Promise.withResolvers<{ result: typeof settings }>();
  request.mockReturnValueOnce(fresh.promise);
  await act(async () => hear("local", await window.parallax.connectionState("local")));
  expect(toggle("Publish agent activity")).toBeNull();
  await click("Continue");
  expect(register).not.toHaveBeenCalled();
  settings.relayPush = false;
  await act(async () => fresh.resolve({ result: { ...settings } }));
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("false");
  await click("Continue");
  expect(register).toHaveBeenCalledOnce();
  expect(writes()).toEqual([["local", "host/settings/set", { relay: true, remote: true }]]);
});

test("an unavailable preference read offers a retry before registration", async () => {
  await show();
  act(() => hear("local", { status: "connecting" }));
  request.mockRejectedValueOnce(new Error("Read failed"));
  await act(async () => hear("local", await window.parallax.connectionState("local")));
  expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain("Read failed");
  await click("Continue");
  expect(register).not.toHaveBeenCalled();
  await click("Retry");
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("true");
  await click("Continue");
  expect(register).toHaveBeenCalledOnce();
});

test("retrying registration applies a new opt-in before a delayed opt-out reload returns", async () => {
  await show();
  await click("Publish agent activity");
  const delayed = Promise.withResolvers<{ result: typeof settings }>();
  register.mockImplementationOnce(async () => {
    request.mockReturnValueOnce(delayed.promise);
    return "Unavailable";
  });
  await click("Continue");
  expect(settings.relayPush).toBe(false);
  const saved = { ...settings };
  await click("Publish agent activity");
  await click("Continue");
  await act(async () => delayed.resolve({ result: saved }));
  expect(toggle("Parallax Connect")?.getAttribute("aria-checked")).toBe("true");
  expect(register).toHaveBeenCalledTimes(2);
  expect(settings.relayPush).toBe(true);
  expect(settings.remote).toBe(true);
});

test("a failed reload retains the confirmed opt-out and permits an immediate opt-in", async () => {
  await show();
  await click("Publish agent activity");
  register.mockImplementationOnce(async () => {
    request.mockRejectedValueOnce(new Error("Read failed"));
    return "Unavailable";
  });
  await click("Continue");
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("false");
  await click("Publish agent activity");
  await click("Continue");
  expect(register).toHaveBeenCalledTimes(2);
  expect(settings.relayPush).toBe(true);
  expect(settings.remote).toBe(true);
});

test("a failed activity opt-out stops publication", async () => {
  await show();
  await click("Publish agent activity");
  request.mockRejectedValueOnce(new Error("Save failed"));
  await click("Continue");
  expect(register).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Save failed");
  expect(settings.relayPush).toBe(true);
});

function Sharing() {
  return (
    <ConnectCard
      access={useLocalAccess()}
      signedOut={false}
      signingIn={false}
      onSignIn={() => {}}
    />
  );
}

const toggle = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);

test("Sharing saves one preference at a time while remote access stays off", async () => {
  await act(async () => root.render(<Sharing />));
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("true");
  expect(toggle("Webhooks")?.getAttribute("aria-checked")).toBe("false");
  await click("Webhooks");
  await click("Publish agent activity");
  expect(writes()).toEqual([
    ["local", "host/settings/set", { relayWebhooks: true }],
    ["local", "host/settings/set", { relayPush: false }],
  ]);
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("false");
  expect(toggle("Webhooks")?.getAttribute("aria-checked")).toBe("true");
  expect(settings.remote).toBe(false);
  expect(settings.agentWork).toBe(false);
});

test("older daemons see no publishing switches even if settings contain values", async () => {
  supportsPublishing = false;
  await show();
  expect(toggle("Publish agent activity")).toBeNull();
  await click("Continue");
  expect(register).toHaveBeenCalledOnce();
  await click("Done");
  await act(async () => root.render(<Sharing />));
  expect(toggle("Publish agent activity")).toBeNull();
  expect(toggle("Webhooks")).toBeNull();
});

test("a pending webhook update locks both switches and failure keeps the saved choices", async () => {
  await act(async () => root.render(<Sharing />));
  const saving = Promise.withResolvers<never>();
  request.mockImplementationOnce(() => saving.promise);
  await click("Webhooks");
  expect(toggle("Webhooks")?.disabled).toBe(true);
  expect(toggle("Publish agent activity")?.disabled).toBe(true);
  await act(async () => saving.reject(new Error("Save failed")));
  expect(toggle("Webhooks")?.disabled).toBe(false);
  expect(toggle("Webhooks")?.getAttribute("aria-checked")).toBe("false");
  expect(toggle("Publish agent activity")?.getAttribute("aria-checked")).toBe("true");
});
