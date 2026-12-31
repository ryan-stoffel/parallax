// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { DeviceHost, RemovedJoined, ParallaxBridge, Profile } from "../../preload/bridge";
import * as notifications from "../notifications";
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
let hear: (hostId: string, state: unknown) => void;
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
    onLocalNetwork: () => () => {},
    onDeviceJoined: () => () => {},
    onConnectNotice: () => () => {},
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
    onConnectionState: (listener) => ((hear = listener as typeof hear), () => {}),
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
const showPage = () =>
  act(async () => root.render(<ParallaxConnectSettings onComputers={() => {}} />));
const signIn = () => act(async () => listeners.forEach((listener) => listener(account)));

test("a fresh sign-in turns Parallax Connect on with nothing to answer, and a launch changes nothing", async () => {
  await act(async () => root.render(<ConnectAfterSignIn />));
  expect(register).not.toHaveBeenCalled();
  // Signed out, then in: that's the whole setup.
  await act(async () => listeners.forEach((listener) => listener(null)));
  await signIn();
  expect(register).toHaveBeenCalledTimes(1);
  expect(writes().at(-1)?.[2]).toEqual({ relay: true, remote: true });
  expect(document.querySelector("dialog")).toBeNull();
  // A second sign-in on a computer that's already on writes nothing.
  await act(async () => listeners.forEach((listener) => listener(null)));
  await signIn();
  expect(register).toHaveBeenCalledTimes(1);
});

test("the switch turns Parallax Connect on in place, and the row says both directions work", async () => {
  await showPage();
  // Off cuts the way in from other networks only: a signed-in device still gets in on this one.
  expect(document.body.textContent).toContain(
    "Off. Your other devices can't reach it from other networks.",
  );
  // Network access is off too, so plxd listens on no network, and nothing is promised there.
  expect(document.body.textContent).toContain(
    "Your other computers and your phone can't reach MacBook until it's on.",
  );
  expect(document.body.textContent).not.toContain("still can on the same network");
  expect(document.body.textContent).toContain("Parallax Connect is off on MacBook");
  await click("Turn on");
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(document.querySelector("dialog")).toBeNull();
  expect(settings).toMatchObject({ relay: true, remote: true });
  expect(document.body.textContent).toContain("Connected. Your other devices can reach it.");
  expect(document.body.textContent).not.toContain("Parallax Connect is off");
});

const status = () => document.querySelector('span[role="status"]')?.textContent;
const connectedText = "Connected. Your other devices can reach it.";

test("a link kept only for notifications and webhooks can be turned off without turning Connect on", async () => {
  await showPage();
  // It names only what's on: webhooks are off here.
  expect(document.body.textContent).toContain("NotificationsOnTurn off");
  expect(document.body.textContent).not.toContain("Webhooks");
  await click("Turn off");
  expect(writes()).toEqual([["local", "host/settings/set", { relay: false }]]);
  expect(register).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("NotificationsOn");
});

test("a failed registration on Turn on says why and changes nothing", async () => {
  const seen = vi.spyOn(notifications, "notify");
  register.mockResolvedValueOnce("The relay didn't accept this sign-in.");
  await showPage();
  await click("Turn on");
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    tone: "error",
    title: "Couldn't turn on Parallax Connect",
    body: "The relay didn't accept this sign-in.",
  });
  expect(writes()).toEqual([]);
  expect(status()).toBe("Off. Your other devices can't reach it from other networks.");
  seen.mockRestore();
});

test("the page follows a link that drops and returns while plxd stays up", async () => {
  vi.useFakeTimers();
  settings.remote = true;
  await showPage();
  expect(status()).toBe(connectedText);
  relayOnline = false;
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(status()).toBe("Connecting…");
  relayOnline = true;
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
  expect(status()).toBe(connectedText);
});

test("with plxd down the page says Not connected, and its switch can't be used", async () => {
  settings.remote = true;
  await showPage();
  expect(status()).toBe(connectedText);
  act(() => hear("local", { status: "connecting" }));
  expect(status()).toBe("Not connected");
  expect(
    document.querySelector<HTMLButtonElement>('[aria-label="Parallax Connect"]')?.disabled,
  ).toBe(true);
});

test("a late answer from an earlier connection can't mark the new one connected", async () => {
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
  expect(status()).toBe(connectedText);
  let finishOld!: () => void;
  holdSessions = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  await click("Refresh");
  act(() => hear("local", { status: "connecting" }));
  expect(status()).toBe("Not connected");
  let finishNew!: () => void;
  holdSessions = new Promise<void>((resolve) => {
    finishNew = resolve;
  });
  await act(async () => hear("local", await window.parallax.connectionState("local")));
  expect(status()).toBe("Connecting…");
  await act(async () => finishOld());
  expect(status()).toBe("Connecting…");
  await act(async () => finishNew());
  expect(status()).toBe(connectedText);
});

test("an older plxd without the publishing switches still turns on, and shows none of them", async () => {
  supportsPublishing = false;
  await showPage();
  await click("Turn on");
  expect(register).toHaveBeenCalledOnce();
  expect(settings).toMatchObject({ relay: true, remote: true });
  await act(async () => root.render(<Sharing />));
  expect(toggle("Publish agent activity")).toBeNull();
  expect(toggle("Webhooks")).toBeNull();
});

test("no code is mentioned unless a computer requires approval", async () => {
  settings.remote = true;
  await showPage();
  expect(document.body.textContent).not.toMatch(/code|Allow|approval/i);
  // An older plxd has no such setting, so the switch isn't there either.
  expect(document.querySelector('[aria-label="Require approval for new devices"]')).toBeNull();
});

test("Require approval says how many computers have it on and sets them all at once", async () => {
  settings.remote = true;
  const approval: Record<string, boolean> = { local: true, "account:studio": false };
  const readOnly = { id: "s", name: "Old laptop", createdAt: "", readOnly: true };
  const usual = request.getMockImplementation()!;
  const answers = async (host: string, method: string, params: object) => ({
    result:
      method === "remote/sessions"
        ? { sessions: [readOnly], listening: true, relay: { connected: true } }
        : {
            ...settings,
            requireApproval: (approval[host] =
              method === "host/settings/set"
                ? !!(params as { requireApproval?: boolean }).requireApproval
                : approval[host]!),
          },
  });
  request.mockImplementation(answers as unknown as typeof usual);
  devices = [{ id: "account:studio", name: "studio", enabled: true } as DeviceHost];
  await showPage();
  expect(document.body.textContent).toContain("On for 1 of 2 computers.");
  // A read-only device may be why, or the user, or a removal: the app can't tell, so it doesn't say.
  expect(document.body.textContent).not.toContain("On because");
  expect(document.body.textContent).toContain("Show setup code");
  // On for one and off for the other: the switch shows neither, and a click turns it on for both.
  const approve = () => document.querySelector('[aria-label="Require approval for new devices"]')!;
  expect(approve().getAttribute("aria-checked")).toBe("mixed");
  await click("Require approval for new devices");
  expect(approval).toEqual({ local: true, "account:studio": true });
  expect(approve().getAttribute("aria-checked")).toBe("true");
  expect(document.body.textContent).toContain(
    "Your computers show a code and ask you before a new device can use them.",
  );
  await click("Require approval for new devices");
  expect(approval).toEqual({ local: false, "account:studio": false });
  expect(approve().getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain(
    "A device signed in to your account can connect without asking, with full access.",
  );
  expect(document.body.textContent).not.toContain("Show setup code");
  request.mockImplementation(usual);
});

test("Require approval names the computers it couldn't change or can't read", async () => {
  settings.remote = true;
  const usual = request.getMockImplementation()!;
  const seen = vi.spyOn(notifications, "notify");
  // studio answers, mini's plxd answers with an error, and build-box isn't connected.
  const up = window.parallax.connectionState.bind(window.parallax);
  window.parallax.connectionState = async (id) =>
    id === "account:box"
      ? ({ status: "failed", error: { message: "no answer" } } as never)
      : up(id);
  let refuse = false;
  request.mockImplementation((async (host: string, method: string) =>
    host === "account:mini" || (refuse && method === "host/settings/set" && host !== "local")
      ? { error: { code: -1, message: "timed out" } }
      : {
          result:
            method === "remote/sessions"
              ? { sessions: [], listening: true, relay: { connected: true } }
              : { ...settings, requireApproval: true },
        }) as unknown as typeof usual);
  devices = ["studio", "mini", "box"].map(
    (name) => ({ id: `account:${name}`, name, enabled: true }) as DeviceHost,
  );
  await showPage();
  // It says what it read, and of which computers it knows nothing.
  expect(document.body.textContent).toContain("Not known for mini and box.");
  refuse = true;
  await click("Require approval for new devices");
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    tone: "error",
    title: "Couldn't change it on studio",
  });
  seen.mockRestore();
  request.mockImplementation(usual);
});

test("Require approval goes by plxd's own sign-in, which hears of the app's a little later", async () => {
  settings.remote = true;
  const usual = request.getMockImplementation()!;
  // plxd leaves the setting out while its user is signed out.
  let plxdSignedIn = true;
  request.mockImplementation((async (_host: string, method: string) => ({
    result:
      method === "remote/sessions"
        ? { sessions: [], listening: true, relay: { connected: true } }
        : { ...settings, ...(plxdSignedIn && { requireApproval: false }) },
  })) as unknown as typeof usual);
  await showPage();
  vi.useFakeTimers();
  try {
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const toggle = () => document.querySelector('[aria-label="Require approval for new devices"]');
    await act(async () => listeners.forEach((listener) => listener(null)));
    expect(toggle()).not.toBeNull();
    plxdSignedIn = false;
    await pass(2000);
    expect(toggle()).toBeNull();
    expect(document.body.textContent).not.toContain("can connect without asking");
    await signIn();
    await pass(4000);
    expect(toggle()).toBeNull();
    plxdSignedIn = true;
    await pass(2000);
    expect(toggle()).not.toBeNull();
    // Both agree, so it stops asking.
    const reads = () =>
      request.mock.calls.filter(([, method]) => method === "host/settings/get").length;
    const before = reads();
    await pass(10_000);
    expect(reads()).toBe(before);
  } finally {
    vi.useRealTimers();
    request.mockImplementation(usual);
  }
});

test("a device that joins shows a notice, and its Remove asks before removing it everywhere", async () => {
  const removed = vi.fn(async (): Promise<string | RemovedJoined> => "It didn't answer.");
  const closed = vi.fn(async () => {});
  let hearJoin: Parameters<ParallaxBridge["onDeviceJoined"]>[0] = () => {};
  window.parallax.onDeviceJoined = (listener) => ((hearJoin = listener), () => {});
  window.parallax.removeJoined = removed;
  window.parallax.closeJoined = closed;
  const seen = vi.spyOn(notifications, "notify");
  await act(async () => root.render(<ConnectAfterSignIn />));
  await act(async () => hearJoin([{ id: "key-1", name: "ryans-air", host: "MacBook" }]));
  const notice = seen.mock.calls.at(-1)![0];
  // It says what the device can do, and what Remove does.
  expect(notice.body).toContain("can use your computers");
  expect(notice.rows!.map((row) => row.text)).toEqual(["ryans-air"]);
  // And which computer it signed in to.
  expect(notice.rows![0]!.detail).toBe("Joined MacBook");
  expect(removed).not.toHaveBeenCalled();
  await act(async () => notice.rows![0]!.action!.run());
  expect(document.querySelector("dialog[open]")!.textContent).toContain(
    "each computer asks before a new device joins",
  );
  // A Remove that fails says so, and the notice is back once the dialog closes.
  await click("Remove");
  expect(removed).toHaveBeenCalledWith("key-1");
  expect(document.querySelector("dialog[open]")!.textContent).toContain("It didn't answer.");
  seen.mockClear();
  await click("Cancel");
  expect(seen.mock.calls.at(-1)![0].rows).toHaveLength(1);
  // Only its X counts as seen.
  await act(async () => seen.mock.calls.at(-1)![0].onClose!());
  expect(closed).toHaveBeenCalledWith(["key-1"]);
});

test("a removed device that a computer still lets in says so, with nothing to press, until each has heard", async () => {
  let hearJoin: Parameters<ParallaxBridge["onDeviceJoined"]>[0] = () => {};
  window.parallax.onDeviceJoined = (listener) => ((hearJoin = listener), () => {});
  const phone = { id: "key-1", name: "Ryan's iPhone", host: "MacBook" };
  // Removed here, while two computers haven't heard.
  window.parallax.removeJoined = async () => (
    hearJoin([{ ...phone, still: ["mini", "studio"] }]),
    { unheard: [] }
  );
  const seen = vi.spyOn(notifications, "notify");
  const inPlace = vi.spyOn(notifications, "update");
  const closed = vi.spyOn(notifications, "dismiss");
  await act(async () => root.render(<ConnectAfterSignIn />));
  await act(async () => hearJoin([phone]));
  await act(async () => seen.mock.calls.at(-1)![0].rows![0]!.action!.run());
  await click("Remove");
  const notice = seen.mock.calls.at(-1)![0];
  expect(seen.mock.calls.map(([each]) => each.title)).not.toContain("Removed Ryan's iPhone");
  expect(notice.title).toBe("Ryan's iPhone may still have access");
  expect(notice.body).toBe(
    "Not confirmed yet by mini and studio, so it may still have access there.",
  );
  expect(notice.rows).toBeUndefined();
  // The names shrink as computers confirm, and it goes after the last one.
  await act(async () => hearJoin([{ ...phone, still: ["studio"] }]));
  expect(inPlace.mock.calls.at(-1)![0].body).toBe(
    "Not confirmed yet by studio, so it may still have access there.",
  );
  // Beside a new device, it's a line with no Remove.
  await act(async () =>
    hearJoin([
      { ...phone, still: ["studio"] },
      { ...phone, id: "key-2" },
    ]),
  );
  const rows = inPlace.mock.calls.at(-1)![0].rows!;
  expect(rows[0]).toEqual({
    text: "Ryan's iPhone may still have access",
    detail: "Not confirmed yet by studio, so it may still have access there.",
  });
  expect(rows[1]!.action!.label).toBe("Remove");
  closed.mockClear();
  await act(async () => hearJoin([]));
  expect(closed).toHaveBeenCalledWith("joined");

  // Out everywhere, it says Removed.
  window.parallax.removeJoined = async () => (hearJoin([]), { unheard: [] });
  await act(async () => hearJoin([phone]));
  await act(async () => seen.mock.calls.at(-1)![0].rows![0]!.action!.run());
  await click("Remove");
  expect(seen.mock.calls.at(-1)![0].title).toBe("Removed Ryan's iPhone");

  // Out here, with two computers that couldn't say. It names them.
  window.parallax.removeJoined = async () => (hearJoin([]), { unheard: ["mini", "studio"] });
  await act(async () => hearJoin([phone]));
  await act(async () => seen.mock.calls.at(-1)![0].rows![0]!.action!.run());
  await click("Remove");
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    title: "Removed Ryan's iPhone here",
    body: "Not confirmed yet by mini and studio, so it may still have access there.",
  });

  // One that comes back later with no name, as when a computer that was asleep still lists it:
  // nothing to press but its X, and no OS notice.
  seen.mockClear();
  await act(async () => hearJoin([{ id: "key-9", name: "", host: "", still: ["mini"] }]));
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    title: "A removed device may still have access",
    system: false,
  });
  expect(seen.mock.calls.at(-1)![0].rows).toBeUndefined();
});

test("the open notice keeps its lines in place: a newer device goes below, whatever the order", async () => {
  let hearJoin: Parameters<ParallaxBridge["onDeviceJoined"]>[0] = () => {};
  window.parallax.onDeviceJoined = (listener) => ((hearJoin = listener), () => {});
  devices = [{ id: "account:key-2", name: "mini", enabled: true } as DeviceHost];
  const seen = vi.spyOn(notifications, "notify");
  const inPlace = vi.spyOn(notifications, "update");
  await act(async () => root.render(<ConnectAfterSignIn />));
  const pixel = { id: "key-1", name: "Pixel 9", host: "MacBook" };
  // A computer gets its listed name.
  const mini = { id: "account:key-2", name: "", host: "MacBook" };
  await act(async () => hearJoin([pixel]));
  expect(seen).toHaveBeenCalledTimes(1);
  // One device has its own words.
  expect(seen.mock.calls[0]![0].body).toBe(
    "It can use your computers. Remove cuts it off from all of them.",
  );
  // The newer one is reported first, and still goes below the line that's there.
  await act(async () => hearJoin([mini, pixel]));
  expect(seen).toHaveBeenCalledTimes(1);
  const notice = inPlace.mock.calls.at(-1)![0];
  expect(notice.rows!.map((row) => row.text)).toEqual(["Pixel 9", "mini"]);
  expect(notice.body).toBe("Each can use your computers. Remove cuts one off from all of them.");
  // The count shows once there are more than fit.
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `d${i}`, name: `d${i}`, host: "" }));
  await act(async () => hearJoin([pixel, mini, ...many]));
  expect(inPlace.mock.calls.at(-1)![0].title).toBe("New on your account (52)");
  // One of the user's own computers: the dialog says what stops working.
  await act(async () => notice.rows![1]!.action!.run());
  const dialog = document.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain("Remove mini?");
  expect(dialog.textContent).toContain("mini is a computer on your account");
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
  // Signed out, Require approval is in Sharing & access, and search leads there.
  const search = (showConnect: boolean) => {
    render(showConnect);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        document.querySelector("input")!,
        "Require approval",
      );
      document.querySelector("input")!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    enter();
    return onSection.mock.calls.at(-1);
  };
  expect(search(false)).toEqual(["sharing", "require-approval"]);
  expect(search(true)).toEqual(["parallaxConnect", "require-approval"]);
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
