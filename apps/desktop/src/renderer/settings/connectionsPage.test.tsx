// @vitest-environment happy-dom
import { act, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { t } from "i18next";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type {
  ConnectionState,
  DeviceHost,
  ParallaxBridge,
  Profile,
  RevokedDevice,
  SavedHost,
} from "../../preload/bridge";
import type {
  RelayCheckResult,
  RemoteSession,
  RemoteSessionsResult,
} from "../../protocol/generated/protocol";
import { pairSteps } from "../../../../mobile/src/pairSteps";
import { ConnectRows } from "../Account";
import { Boot } from "../hosted/Boot";
import { Notifications } from "../notifications";
import { browserSwitchOff } from "../webBridge";
import { ConnectionSettings } from "./ConnectionSettings";
import { searchSettings } from "./search";
import { SharingSettings } from "./SharingSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const connected: ConnectionState = {
  status: "connected",
  plxd: "0.4.0",
  protocol: 1,
  capabilities: {},
};
let remote = false;
let remoteWeb = false;
let relay = false;
// Absent on a plxd without agent work.
let agentWork: boolean | undefined;
// Absent on a plxd without the hosted client.
let hostedClient: boolean | undefined;
// Absent on a plxd that can't open its localhost sites to other devices.
let localhostSites: boolean | undefined;
// Absent on a plxd where every new device asks (0116).
let requireApproval: boolean | undefined;
let sessions: RemoteSession[] = [];
let hosts: SavedHost[] = [];
type Set = {
  remote?: boolean;
  remoteWeb?: boolean;
  relay?: boolean;
  hostedClient?: boolean;
  localhostSites?: boolean;
  requireApproval?: boolean;
};
const request = vi.fn(async (_host: string, method: string, params: Set) => {
  const settings = () => ({
    result: {
      autoResume: true,
      remote,
      remoteWeb,
      relay,
      ...(agentWork !== undefined && { agentWork }),
      ...(hostedClient !== undefined && { hostedClient }),
      ...(localhostSites !== undefined && { localhostSites }),
      ...(requireApproval !== undefined && { requireApproval }),
    },
    logId: "log",
  });
  if (method === "host/settings/get") return settings();
  if (method === "host/settings/set") {
    remote = params.remote ?? remote;
    remoteWeb = params.remoteWeb ?? remoteWeb;
    relay = params.relay ?? relay;
    hostedClient = params.hostedClient ?? hostedClient;
    localhostSites = params.localhostSites ?? localhostSites;
    requireApproval = params.requireApproval ?? requireApproval;
    return settings();
  }
  if (method === "remote/pair")
    return {
      result: { code: "7KQ-4M2", expiresAt: "", name: "macbook", addresses: ["192.168.1.20"] },
      logId: "log",
    };
  if (method === "remote/sessions")
    return {
      result: {
        sessions,
        listening: remote,
        pairing: remote,
        fingerprint: "ab".repeat(32),
        relay: { connected: relay },
      },
      logId: "log",
    };
  return { error: { code: -32601, message: "no" } };
});
const pairLan = vi.fn(async () => undefined);
const registerRelay = vi.fn(async (): Promise<string | undefined> => undefined);
const host = (hostId: string, thisComputer: boolean) => ({
  hostId,
  name: "macbook",
  online: thisComputer,
  thisComputer,
});
let relayHosts = [host("a", true), host("b", false)];
const removeRelayHost = vi.fn(async (hostId: string) => {
  relayHosts = relayHosts.filter((h) => h.hostId !== hostId);
  return relayHosts;
});
const discoverLan = vi.fn(async () => [{ id: "0", name: "studio" }]);
const signedIn = { name: "Ryan", firstName: "Ryan", lastName: "", email: "ryan@example.com" };
let profile: Profile | null = signedIn;
const signIn = vi.fn(async (): Promise<string | undefined> => undefined);
const removeHost = vi.fn(async (): Promise<string | undefined> => undefined);
const installPlxd = vi.fn(async (): Promise<string | undefined> => undefined);
const editRoutes = vi.fn(async (): Promise<string | undefined> => undefined);
// What main tells every listener, as it does when something changes.
const profileListeners = new Set<(profile: Profile | null) => void>();
const deviceListeners = new Set<(devices: DeviceHost[]) => void>();
const stateListeners = new Set<(hostId: string, state: ConnectionState) => void>();
let devices: DeviceHost[] = [];
const showDevices = (next: DeviceHost[]) => {
  devices = next;
  for (const listener of deviceListeners) listener(devices);
};
const device = (id: string, name: string, more: object = {}) =>
  ({
    id,
    name,
    icon: "server",
    detected: "server",
    hostName: name,
    enabled: true,
    ...more,
  }) as DeviceHost;

beforeEach(() => {
  remote = false;
  remoteWeb = false;
  requireApproval = undefined;
  relay = false;
  agentWork = undefined;
  localhostSites = undefined;
  hostedClient = undefined;
  sessions = [];
  hosts = [{ id: `lan:${"ab".repeat(32)}`, name: "studio", routes: ["192.168.1.20"] }];
  profile = signedIn;
  devices = [];
  profileListeners.clear();
  deviceListeners.clear();
  stateListeners.clear();
  signIn.mockReset().mockResolvedValue(undefined);
  removeHost.mockClear();
  installPlxd.mockClear();
  editRoutes.mockClear();
  request.mockClear();
  pairLan.mockClear();
  registerRelay.mockClear();
  relayHosts = [host("a", true), host("b", false)];
  window.parallax = {
    platform: "darwin",
    request: request as unknown as ParallaxBridge["request"],
    pairLan,
    registerRelay,
    relayHosts: async () => relayHosts,
    removeRelayHost,
    discoverLan,
    hosts: async () => hosts,
    onHosts: () => () => {},
    onConnect: () => () => {},
    onDevices: (listener) => {
      deviceListeners.add(listener);
      listener(devices);
      return () => deviceListeners.delete(listener);
    },
    onLocalName: () => () => {},
    onLocalNetwork: () => () => {},
    onDeviceJoined: () => () => {},
    onProfile: (listener) => {
      profileListeners.add(listener);
      listener(profile);
      return () => profileListeners.delete(listener);
    },
    signIn,
    removeHost,
    installPlxd,
    editRoutes,
    version: async () => "0.4.0",
    discoverAccount: async () => {},
    onKeyStanding: () => () => {},
    onAccountMove: () => () => {},
    onConnectNotice: () => () => {},
    onRelayUsage: () => () => {},
    connectionState: async () => connected,
    onConnectionState: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
  } as Partial<ParallaxBridge> as ParallaxBridge;
});

let unmount = () => {};
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Notifications"] button[aria-label="Close"]',
  ))
    act(() => close.click());
  act(() => unmount());
  vi.useRealTimers();
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = async (element: Element) => {
  await act(async () => (element as HTMLElement).click());
  await settle();
};

/** Renders one of the two Connections pages, with the app's notifications, and waits for it to settle. */
async function show(Page: ComponentType) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root.render(
      <>
        <Page />
        <Notifications />
      </>,
    ),
  );
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  await settle();
}
/** A computer's card on Computers, and a button in it. */
const cardOf = (id: string) => document.querySelector(`li[data-device="${id}"]`);
const inCard = (id: string, name: string) =>
  [...cardOf(id)!.querySelectorAll("button")].find((b) => b.textContent === name)!;
test("making a device read-only asks first, says it's for good, and a failure says why", async () => {
  const session = { id: "s1", name: "phone", createdAt: "2026-11-04T00:00:00Z" };
  const makeDeviceReadOnly = vi.fn(async (): Promise<RemoteSessionsResult | string> => ({
    sessions: [{ ...session, readOnly: true }],
    listening: true,
    pairing: false,
  }));
  window.parallax.makeDeviceReadOnly = makeDeviceReadOnly;
  window.parallax.connectionState = async () => ({
    ...connected,
    capabilities: { readOnlyDevices: {} },
  });
  sessions = [session];
  await show(SharingSettings);

  // The devices' card, since other cards have a Cancel and a Remove of their own.
  const button = (name: string) =>
    [...document.querySelectorAll('section[aria-label="Devices with access"] button')].find(
      (b) => b.textContent === name,
    )!;
  // The first click only asks. Cancel leaves it as it was.
  await click(button("Make read-only"));
  expect(makeDeviceReadOnly).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("This can't be undone.");
  await click(button("Cancel"));
  expect(document.body.textContent).not.toContain("This can't be undone.");

  makeDeviceReadOnly.mockResolvedValueOnce("the store is locked");
  await click(button("Make read-only"));
  await click(button("Make read-only"));
  expect(document.querySelector('[aria-label="Notifications"]')?.textContent).toContain(
    "the store is locked",
  );

  await click(button("Make read-only"));
  await click(button("Make read-only"));
  expect(makeDeviceReadOnly).toHaveBeenCalledWith("s1");
  // It's marked, and says how to get full access back, for a paired device or a signed-in one.
  const said = document.body.textContent;
  expect(said).toContain("phoneRead-only");
  expect(said).toContain("pair it again or choose Start over with a new key on that device.");
  // Nothing offers to undo it, only Revoke.
  expect(button("Make read-only")).toBeUndefined();
  expect(button("Revoke")).toBeDefined();
});

test("Check connection names the part that failed and copies the report", async () => {
  relay = true;
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const checkRelay = vi.fn(async (): Promise<RelayCheckResult | string> => ({
    failed: "listener",
    problem: "The listener is off.",
    fix: "Turn it on.",
    diagnostics: "Result: failed at listener",
  }));
  window.parallax.checkRelay = checkRelay;
  await show(SharingSettings);
  expect(button("Copy diagnostics")).toBeUndefined();

  await click(button("Check connection"));
  expect(document.body.textContent).toContain("Listener failed. The listener is off. Turn it on.");
  await click(button("Copy diagnostics"));
  expect(writeText).toHaveBeenCalledWith("Result: failed at listener");

  checkRelay.mockResolvedValueOnce({ roundTripMs: 42, diagnostics: "Result: passed" });
  await click(button("Check connection"));
  expect(document.body.textContent).toContain("Working. The connection took 42 ms.");

  // Signed out, or plxd out of reach: only the reason, and nothing to copy.
  checkRelay.mockResolvedValueOnce("Sign in first.");
  await click(button("Check connection"));
  expect(document.body.textContent).toContain("Sign in first.");
  expect(button("Copy diagnostics")).toBeUndefined();
});

test("signed-in users manage publication on the Connect page and see relay usage here", async () => {
  remote = true;
  relay = true;
  const onSection = vi.fn();
  await show(() => <SharingSettings onSection={onSection} />);
  expect(document.querySelector('[role="switch"][aria-label="Parallax Connect"]')).toBeNull();
  await click(button("Manage"));
  expect(onSection).toHaveBeenCalledWith("parallaxConnect");
  expect(registerRelay).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("2 of 10 computers on your account");
});

test("an account computer this app has no device for has a card, and its Remove asks first", async () => {
  relay = true;
  await show(ConnectionSettings);
  // It's listed once, and its menu's Remove frees its place on the account.
  const card = cardOf("relay:b")!;
  // The same words as its place on the map, and nothing the app can't know.
  expect(card.textContent).toContain("Not reachable");
  const onMap = [...document.querySelectorAll("button[title]")].filter((b) =>
    b.textContent?.includes("Not reachable"),
  );
  expect(onMap).toHaveLength(1);
  await click(card.querySelector('[role="menuitem"]')!);
  // It asks first, and Cancel keeps the computer.
  const dialog = card.querySelector("dialog")!;
  expect(dialog.textContent).toContain("none of your computers or devices reach it anymore");
  expect(removeRelayHost).not.toHaveBeenCalled();
  const inDialog = (name: string) =>
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === name)!;
  await click(inDialog("Cancel"));
  expect(removeRelayHost).not.toHaveBeenCalled();
  await click(inDialog("Remove"));
  expect(removeRelayHost).toHaveBeenCalledWith("b");
  expect(document.querySelector('li[data-device="relay:b"]')).toBeNull();
  // This computer is never in the list of the others.
  expect(document.querySelector('li[data-device="relay:a"]')).toBeNull();
});

test("signed out, Parallax Connect offers Sign in where its switch can't turn on", async () => {
  profile = null;
  await show(SharingSettings);
  expect(document.querySelector('[role="switch"][aria-label="Parallax Connect"]')).toBeNull();
  await click(button("Sign in"));
  expect(signIn).toHaveBeenCalledWith(false);
  expect(registerRelay).not.toHaveBeenCalled();
});

test("Add computer offers no LAN pairing in a browser", async () => {
  const offersLan = () =>
    [...document.querySelectorAll("button")].some((b) =>
      b.textContent?.includes("On this network"),
    );
  await show(ConnectionSettings);
  expect(offersLan()).toBe(true);
  unmount();
  window.parallax = { ...window.parallax, web: true };
  await show(ConnectionSettings);
  expect(offersLan()).toBe(false);
});

test("plxd's own web client, signed out, offers no sign-in and says it takes the desktop app", async () => {
  profile = null;
  const offersSignIn = () =>
    [...document.querySelectorAll("button")].some((b) =>
      b.textContent?.includes("Sign in to Parallax Connect"),
    );
  await show(ConnectionSettings);
  expect(offersSignIn()).toBe(true);
  unmount();
  window.parallax = { ...window.parallax, web: true };
  await show(ConnectionSettings);
  expect(offersSignIn()).toBe(false);
  expect(document.body.textContent).toContain(
    "To connect the computers on your Parallax account, sign in from the Parallax desktop app.",
  );
});

test("a computer that can't take agent work says why in its card, with its switch off", async () => {
  devices = [
    device("account:old", "old-box", { routes: ["relay:old"] }),
    device("account:allow", "allow-box", { addedWithAllow: true, routes: ["relay:allow"] }),
    device("account:fine", "fine-box", { routes: ["relay:fine"] }),
  ];
  window.parallax.connectionState = async (id) =>
    id === "account:old" ? connected : { ...connected, capabilities: { agentWork: {} } };
  await show(ConnectionSettings);
  // Each computer's own switch is in its card, once it's opened.
  const open = async (id: string, name: string) => {
    await click(cardOf(id)!.querySelector(`[aria-label="1 route to ${name}"]`)!);
    return cardOf(id)!.querySelector('[data-setting="agents-can-work-on"]')!;
  };
  const toggle = (name: string) =>
    document.querySelector<HTMLButtonElement>(
      `[role="switch"][aria-label="Let agents on my other computers work on ${name}"]`,
    )!;
  expect((await open("account:old", "old-box")).textContent).toContain("Needs updating");
  expect(toggle("old-box").disabled).toBe(true);
  const unproven = await open("account:allow", "allow-box");
  expect(unproven.textContent).toContain("Type the code it shows first");
  expect(toggle("allow-box").disabled).toBe(true);
  // Its code is typed right there, and a connected computer has none to compare instead (0116).
  await click(
    [...unproven.querySelectorAll("button")].find((b) => b.textContent === "Enter code")!,
  );
  const asked = document.querySelector("dialog[open]")!;
  expect(asked.querySelector("input")).not.toBeNull();
  expect(asked.textContent).not.toContain("Compare codes instead");
  // One that can says what turning it on allows, at the switch.
  expect((await open("account:fine", "fine-box")).textContent).toContain(
    "Agents on your other computers can run commands there as you. Also turns on pairing there.",
  );
  expect(toggle("fine-box").disabled).toBe(false);
});

test("Sharing & access turns this computer's localhost sites off, on a plxd that has them", async () => {
  const name = '[aria-label="Let your devices open this computer\'s localhost sites"]';
  await show(SharingSettings);
  expect(document.querySelector(name)).toBeNull();
  act(() => unmount());

  localhostSites = true;
  await show(SharingSettings);
  const toggle = document.querySelector<HTMLButtonElement>(name)!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle.click());
  expect(request).toHaveBeenCalledWith("local", "host/settings/set", { localhostSites: false });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

test("every setting a search finds on Computers or Sharing & access is on that page", async () => {
  // With everything on and signed in, and with pairing off, nothing paired and signed out.
  for (const on of [true, false]) {
    remote = on;
    relay = on;
    agentWork = false;
    hostedClient = false;
    localhostSites = true;
    requireApproval = false;
    profile = on ? signedIn : null;
    window.parallax.connectionState = async () => ({
      ...connected,
      capabilities: { agentWork: {} },
    });
    for (const [section, Page] of [
      ["connections", ConnectionSettings],
      ["sharing", SharingSettings],
    ] as const) {
      await show(Page);
      const found = searchSettings("").filter((r) => r.section === section && r.anchor);
      expect(found.map((r) => r.title)).toEqual(
        expect.arrayContaining(
          section === "connections"
            ? ["SSH hosts", "Add computer", "Load Balancer"]
            : [
                "Parallax Connect",
                "SSH",
                "Same network",
                "Devices with access",
                "Pair a device",
                "Setup code",
                "Version",
              ],
        ),
      );
      for (const { title, anchor } of found)
        expect(document.querySelector(`[data-setting="${anchor}"]`), title).not.toBeNull();
      act(() => unmount());
    }
  }
  // Nothing still points at the one page there was.
  expect(searchSettings("reach from anywhere")[0]).toMatchObject({ section: "sharing" });
  expect(searchSettings("ssh hosts")[0]).toMatchObject({ section: "connections" });
});

test("a computer removed from its card doesn't come back as one the app has no device for", async () => {
  relay = true;
  devices = [device("account:b", "macbook-b")];
  // Main takes it off the relay, then tells the windows it's gone.
  const removeDevice = vi.fn(async (): Promise<string | undefined> => {
    relayHosts = relayHosts.filter((h) => h.hostId !== "b");
    showDevices([]);
    return undefined;
  });
  window.parallax.removeDevice = removeDevice;
  await show(ConnectionSettings);
  expect(cardOf("relay:b")).toBeNull();

  await click(inCard("account:b", "Remove…"));
  await click(inCard("account:b", "Remove"));
  expect(removeDevice).toHaveBeenCalledWith("account:b");
  expect(cardOf("account:b")).toBeNull();
  expect(cardOf("relay:b")).toBeNull();
});

test("the code dialog a card opens follows the computer to its next step", async () => {
  window.parallax.connectionState = async (id) =>
    id === "local" ? connected : { status: "connecting" };
  window.parallax.answerCompare = () => new Promise(() => {});
  const newbox = (step: "compare" | "confirm") =>
    device("account:new", "newbox", { access: { step, code: "482913" } });
  devices = [newbox("compare")];
  await show(ConnectionSettings);
  await click(inCard("account:new", "Compare code"));
  const dialog = () =>
    [...document.querySelectorAll("dialog[open]")].find((d) => d.textContent?.includes("482 913"))!;
  expect(dialog().textContent).toContain("Allow it only if newbox shows this code");

  // Allowed here, it waits on newbox, and says what to do there.
  await act(async () => showDevices([newbox("confirm")]));
  expect(dialog().textContent).toContain("Press Enter in newbox's terminal");

  // It connects another way, so there's no code to take. Asking again later opens nothing by itself.
  await act(async () => showDevices([device("account:new", "newbox")]));
  expect(dialog()).toBeUndefined();
  await act(async () => showDevices([newbox("compare")]));
  expect(dialog()).toBeUndefined();
});

test("signing in from Parallax Connect shows it on once plxd turns it on", async () => {
  profile = null;
  // Signing in registers this computer, which turns its relay on, and tells the windows who it is.
  signIn.mockImplementation(async () => {
    relay = true;
    profile = signedIn;
    for (const listener of profileListeners) listener(profile);
    return undefined;
  });
  await show(SharingSettings);
  await click(button("Sign in"));
  expect(document.body.textContent).toContain("Connected · 2 of 10");
  expect(button("Check connection")).toBeDefined();
});

/** Signs in from the row, with plxd turning the relay on `after` ms later, or never. */
async function signInSlowly(after?: number) {
  signIn.mockImplementation(async () => {
    if (after !== undefined) setTimeout(() => (relay = true), after);
    profile = signedIn;
    for (const listener of profileListeners) listener(profile);
    return undefined;
  });
  await click(button("Sign in"));
}
const settingsReads = () =>
  request.mock.calls.filter(([, method]) => method === "host/settings/get").length;
/** Lets `ms` pass half a second at a time, so each timer's update renders before the next. */
const pass = async (ms: number) => {
  for (let t = 0; t < ms; t += 500)
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
};

test("after a sign-in, the page reads the settings until Parallax Connect is on, then stops", async () => {
  vi.useFakeTimers();
  profile = null;
  requireApproval = false;
  await show(SharingSettings);
  await signInSlowly(2000);
  // The read at the sign-in and the one 1.5 s later are both too early.
  await pass(1500);
  expect(button("Check connection")).toBeUndefined();
  await pass(1500);
  expect(button("Check connection")).toBeDefined();
  const reads = settingsReads();
  await pass(10_000);
  expect(settingsReads()).toBe(reads);
});

test("the reads after a sign-in stop after half a minute, and at a sign-out", async () => {
  vi.useFakeTimers();
  profile = null;
  await show(SharingSettings);
  await signInSlowly();
  await pass(30_000);
  const reads = settingsReads();
  expect(reads).toBeGreaterThan(10);
  await pass(10_000);
  expect(settingsReads()).toBe(reads);

  // Signed in again, it reads again, and a sign-out stops it.
  const signOut = () =>
    act(async () => {
      for (const listener of profileListeners) listener(null);
    });
  await signOut();
  await act(async () => {
    for (const listener of profileListeners) listener(signedIn);
  });
  await pass(3000);
  expect(settingsReads()).toBeGreaterThan(reads);
  await signOut();
  const after = settingsReads();
  await pass(10_000);
  expect(settingsReads()).toBe(after);
});

test("removing an SSH host or a paired computer asks first", async () => {
  const studio = hosts[0]!.id;
  hosts = [...hosts, { id: "ssh-1", name: "devbox", destination: "ryan@devbox" }];
  await show(ConnectionSettings);
  for (const id of [studio, "ssh-1"]) {
    await click(inCard(id, "Remove…"));
    expect(cardOf(id)!.querySelector("dialog[open]")!.textContent).toContain(
      "Parallax here stops connecting to it",
    );
    await click(inCard(id, "Cancel"));
    expect(removeHost).not.toHaveBeenCalledWith(id);
    await click(inCard(id, "Remove…"));
    await click(inCard(id, "Remove"));
    expect(removeHost).toHaveBeenCalledWith(id);
  }
});

test("Update asks first, says what it stops, and stops asking once it isn't needed", async () => {
  hosts = [{ id: "ssh-1", name: "devbox", destination: "ryan@devbox" }];
  const older = { ...connected, plxd: "0.3.0" };
  window.parallax.connectionState = async (id) => (id === "ssh-1" ? older : connected);
  await show(ConnectionSettings);
  const warning = () => cardOf("ssh-1")!.querySelector('[role="alert"]');
  await click(inCard("ssh-1", "Update"));
  expect(installPlxd).not.toHaveBeenCalled();
  expect(warning()!.textContent).toBe("Updating stops the agents running there.");
  await click(inCard("ssh-1", "Cancel"));
  expect(warning()).toBeNull();
  expect(installPlxd).not.toHaveBeenCalled();

  // It updates by itself while the question is up: nothing is left to confirm.
  await click(inCard("ssh-1", "Update"));
  await act(async () => {
    for (const listener of stateListeners) listener("ssh-1", connected);
  });
  expect(warning()).toBeNull();
  expect(inCard("ssh-1", "Update")).toBeUndefined();

  await act(async () => {
    for (const listener of stateListeners) listener("ssh-1", older);
  });
  await click(inCard("ssh-1", "Update"));
  await click(inCard("ssh-1", "Update"));
  expect(installPlxd).toHaveBeenCalledWith("ssh-1");
});

test("a card says where a connection stopped in one sentence, and keeps the try's id on one line while it retries (PLX-1996)", async () => {
  const failed = (error: object, retrying = false): ConnectionState =>
    ({ status: "failed", retrying, error: { reason: "exited", message: "", ...error } }) as never;
  const hear = (state: ConnectionState) =>
    act(async () => stateListeners.forEach((listener) => listener("account:mini", state)));
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  let first: ConnectionState = failed({ message: "exit status 1" });
  window.parallax.connectionState = async (id) => (id === "local" ? connected : first);
  devices = [device("account:mini", "mac-mini")];
  await show(ConnectionSettings);
  const card = () => cardOf("account:mini")!;
  const id = () => card().querySelector("code")?.parentElement?.parentElement;

  // With nothing known of the try, as with an older plxd, the card is as it was.
  expect(card().textContent).toContain("exit status 1");
  expect(id()).toBeUndefined();

  // Its id sits beside Try again, under the sentence main wrote.
  const stop = { id: "f4092b4cdb1cc945", stage: "key", reason: "wrongKey" };
  await hear(failed({ message: "Another computer answered.", attempt: stop }));
  expect(card().textContent).toContain("Another computer answered.");
  expect(card().textContent).not.toContain("wrongKey");
  expect(id()!.textContent).toBe("ID f4092b4cdb1cc945");
  // Copy gives support the stage and the reason with it.
  await click(card().querySelector(`[aria-label="Copy connection ID"]`)!);
  expect(writeText).toHaveBeenCalledWith("f4092b4cdb1cc945 stopped at key: wrongKey");

  // The next try is under way: the line stays, the same element with the same id.
  const line = id()!;
  await hear({ status: "connecting" });
  expect(id()).toBe(line);
  expect(line.textContent).toBe("ID f4092b4cdb1cc945");
  // It stops somewhere else: the same line, with the new try's id and sentence.
  const next = { id: "0a1b2c3d4e5f6a7b", stage: "stream", reason: "busy" };
  await hear(failed({ message: "Too many connections.", attempt: next }, true));
  expect(id()).toBe(line);
  expect(line.textContent).toBe("ID 0a1b2c3d4e5f6a7b");
  expect(card().textContent).toContain("Too many connections.");

  // Connected, there's no try to name.
  first = connected;
  await hear(connected);
  expect(id()).toBeUndefined();
});

test("a Same network card keeps its own advice beside the try's id (PLX-1996)", async () => {
  const lan = `lan:${"ab".repeat(32)}`;
  const message =
    "studio doesn't know this computer anymore. Remove it, then pair again with a new code.";
  const attempt = { id: "f4092b4cdb1cc945", stage: "access", reason: "notApproved" } as const;
  window.parallax.connectionState = async (id) =>
    id === lan
      ? { status: "failed", retrying: false, error: { reason: "refused", message, attempt } }
      : connected;
  await show(ConnectionSettings);
  const said = cardOf(lan)!.textContent;
  expect(said).toContain(message);
  expect(said).toContain("ID f4092b4cdb1cc945");
});

test("this computer's failure is printed in its Version row, not left to a tooltip", async () => {
  window.parallax.connectionState = async () => ({
    status: "failed",
    retrying: false,
    error: { reason: "exited", message: "plxd exited: its database is locked." },
  });
  await show(SharingSettings);
  expect(document.querySelector('[data-setting="version"]')!.textContent).toContain(
    "plxd exited: its database is locked.",
  );
});

test("Sharing & access opened just after a sign-in on Computers still waits for Parallax Connect", async () => {
  vi.useFakeTimers();
  profile = null;
  await show(ConnectionSettings);
  // Add computer's Sign in. plxd turns the relay on two seconds later.
  signIn.mockImplementation(async () => {
    setTimeout(() => (relay = true), 2000);
    profile = signedIn;
    for (const listener of profileListeners) listener(profile);
    return undefined;
  });
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith("Sign in to Parallax"),
    )!,
  );
  act(() => unmount());
  await show(SharingSettings);
  expect(button("Check connection")).toBeUndefined();
  await pass(3000);
  expect(button("Check connection")).toBeDefined();
});

test("a card opens to its routes, and an account computer's can be moved, added and removed", async () => {
  devices = [
    device("account:b", "build-box", {
      routes: ["192.168.1.20:7341", "box.example.com:7400", "relay:b"],
      addedRoutes: ["box.example.com:7400"],
      route: "192.168.1.20:7341",
    }),
  ];
  await show(ConnectionSettings);
  // Each card's summary counts its routes, and that count opens them.
  const routes = (id: string) =>
    [...cardOf(id)!.querySelectorAll("li[data-route]")].map((li) => li.textContent);
  expect(routes("account:b")).toEqual([]);
  await click(cardOf("account:b")!.querySelector('[aria-label="3 routes to build-box"]')!);
  expect(routes("account:b")).toEqual([
    "Same network192.168.1.20:7341Connected",
    "Directbox.example.com:7400Added",
    "Parallax Connect",
  ]);
  const labelled = (label: string) =>
    cardOf("account:b")!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  // Any route but Parallax Connect can be removed: an added one, and one the computer reports.
  expect(labelled("Remove Parallax Connect")).toBeNull();
  await click(labelled("Remove box.example.com:7400")!);
  expect(editRoutes).toHaveBeenCalledWith("account:b", { remove: "box.example.com:7400" });
  await click(labelled("Remove 192.168.1.20:7341")!);
  expect(editRoutes).toHaveBeenCalledWith("account:b", { remove: "192.168.1.20:7341" });
  // Add route asks for an address, and says why one won't do.
  editRoutes.mockResolvedValueOnce("Enter an address, with a port if it isn't 7341.");
  await click(inCard("account:b", "Add route"));
  await click(inCard("account:b", "Add"));
  expect(editRoutes).toHaveBeenCalledWith("account:b", { add: "" });
  expect(cardOf("account:b")!.querySelector('[role="alert"]')!.textContent).toContain(
    "Enter an address",
  );

  // A paired computer's routes are only listed.
  const studio = hosts[0]!.id;
  await click(cardOf(studio)!.querySelector('[aria-label="1 route to studio"]')!);
  expect(routes(studio)).toEqual(["Same network192.168.1.20Connected"]);
  expect(cardOf(studio)!.querySelector('button[aria-label^="Move"]')).toBeNull();
});

test("a route moves by dragging its handle, or with the arrow keys while the handle has focus", async () => {
  const order = ["192.168.1.20:7341", "100.101.12.9:7341", "relay:b"];
  devices = [device("account:b", "build-box", { routes: order })];
  // Main saves each one-step move and sends the new order, as it does.
  editRoutes.mockImplementation(async (...args: unknown[]) => {
    const { move, by } = args[1] as { move: string; by: -1 | 1 };
    const list = [...devices[0]!.routes!];
    const at = list.indexOf(move);
    [list[at], list[at + by]] = [list[at + by]!, list[at]!];
    showDevices([{ ...devices[0]!, routes: list }]);
    return undefined;
  });
  await show(ConnectionSettings);
  await click(cardOf("account:b")!.querySelector('[aria-label="3 routes to build-box"]')!);
  const shown = () =>
    [...cardOf("account:b")!.querySelectorAll("li[data-route]")].map((li) =>
      li.getAttribute("data-route"),
    );
  const row = (route: string) => cardOf("account:b")!.querySelector(`li[data-route="${route}"]`)!;
  const handle = (name: string) =>
    cardOf("account:b")!.querySelector<HTMLButtonElement>(`button[aria-label="Move ${name}"]`)!;
  const fire = (target: Element, type: string) =>
    act(() => {
      target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    });

  // Dragged from the bottom to the top: it shows there while held, then saves as two moves up.
  fire(handle("Parallax Connect"), "pointerdown");
  expect(row("relay:b").getAttribute("draggable")).toBe("true");
  fire(row("relay:b"), "dragstart");
  fire(row("192.168.1.20:7341"), "dragover");
  expect(shown()).toEqual(["relay:b", "192.168.1.20:7341", "100.101.12.9:7341"]);
  expect(editRoutes).not.toHaveBeenCalled();
  fire(row("192.168.1.20:7341"), "drop");
  await settle();
  expect(editRoutes.mock.calls).toEqual([
    ["account:b", { move: "relay:b", by: -1 }],
    ["account:b", { move: "relay:b", by: -1 }],
  ]);
  expect(shown()).toEqual(["relay:b", "192.168.1.20:7341", "100.101.12.9:7341"]);

  // A drag let go anywhere else puts it back and saves nothing.
  editRoutes.mockClear();
  fire(handle("192.168.1.20:7341"), "pointerdown");
  fire(row("192.168.1.20:7341"), "dragstart");
  fire(row("relay:b"), "dragover");
  fire(row("192.168.1.20:7341"), "dragend");
  expect(shown()).toEqual(["relay:b", "192.168.1.20:7341", "100.101.12.9:7341"]);
  expect(editRoutes).not.toHaveBeenCalled();

  // From the keyboard: Down moves it a step, keeps the focus on its handle, and says where it is.
  handle("Parallax Connect").focus();
  const key = async (name: string) => {
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
    });
    await settle();
  };
  await key("ArrowDown");
  expect(editRoutes).toHaveBeenCalledWith("account:b", { move: "relay:b", by: 1 });
  expect(shown()).toEqual(["192.168.1.20:7341", "relay:b", "100.101.12.9:7341"]);
  expect(document.activeElement).toBe(handle("Parallax Connect"));
  expect(cardOf("account:b")!.querySelector('[role="status"]')!.textContent).toBe(
    "Parallax Connect moved to 2 of 3.",
  );
  // Up at the top does nothing.
  await key("ArrowUp");
  editRoutes.mockClear();
  await key("ArrowUp");
  expect(editRoutes).not.toHaveBeenCalled();
});

test("Reset routes in a card's menu undoes removed routes and the order, once there's something to undo", async () => {
  devices = [device("account:b", "build-box", { routes: ["192.168.1.20:7341", "relay:b"] })];
  await show(ConnectionSettings);
  const reset = () =>
    [...cardOf("account:b")!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Reset routes",
    )!;
  expect(reset().disabled).toBe(true);
  act(() => showDevices([{ ...devices[0]!, routesChanged: true }]));
  await settle();
  expect(reset().disabled).toBe(false);
  await click(reset());
  expect(editRoutes).toHaveBeenCalledWith("account:b", { reset: true });
  // The footnote says where to undo it.
  await click(cardOf("account:b")!.querySelector('[aria-label="2 routes to build-box"]')!);
  expect(cardOf("account:b")!.textContent).toContain("Reset routes, in this computer's menu");
});

test("the browser client's first screen names the page, switch, row and button as this page shows them (PLX-1999)", async () => {
  const names = {
    page: "Sharing & access",
    setting: "Parallax on the web",
    row: "Open in a browser from anywhere",
    button: "Show link",
  };
  // The first screen's steps, which insert the four names.
  const first = document.body.appendChild(document.createElement("div"));
  const root = createRoot(first);
  act(() => root.render(<Boot screen={{ kind: "link" }} act={() => {}} />));
  const steps = first.textContent;
  act(() => root.unmount());
  first.remove();
  for (const name of Object.values(names)) expect(steps).toContain(name);

  // The page itself: a name changed here and not there fails this test.
  relay = true;
  hostedClient = true;
  await show(SharingSettings);
  const texts = (selector: string) =>
    [...document.querySelectorAll(selector)].map((element) => element.textContent);
  expect(texts("h1, h2")).toContain(names.page);
  const card = document.querySelector('section[aria-label="Parallax Connect"]')!;
  expect(card.querySelector(`[role="switch"][aria-label="${names.setting}"]`)).not.toBeNull();
  const leaf = (text: string) =>
    [...card.querySelectorAll("*")].find(
      (element) => element.children.length === 0 && element.textContent === text,
    )!;
  expect(leaf(names.setting)).toBeDefined();
  const button = [...card.querySelectorAll("button")].find((b) => b.textContent === names.button)!;
  expect(button.disabled).toBe(false);
  // The button's own row is the one the screen names.
  const row = leaf(names.row);
  expect(row).toBeDefined();
  let shared = row.parentElement!;
  while (!shared.contains(button)) shared = shared.parentElement!;
  expect(shared.querySelector('[role="switch"]')).toBeNull();
});

test("with Parallax Connect off, the link's row says it needs it beside its disabled button (PLX-2055)", async () => {
  relay = false;
  hostedClient = true;
  await show(SharingSettings);
  const card = document.querySelector('section[aria-label="Parallax Connect"]')!;
  const button = [...card.querySelectorAll("button")].find((b) => b.textContent === "Show link")!;
  expect(button.disabled).toBe(true);
  const row = button.parentElement!.parentElement!;
  expect(row.textContent).toContain("Open in a browser from anywhere");
  expect(row.textContent).toContain("Needs Parallax Connect");
  expect(row.textContent).not.toContain("Shows a link and a QR code");
});

/** Every name the page shows: a button's text, and text with no element inside it. */
const namesShown = () =>
  new Set(
    [...document.querySelectorAll("*")]
      .filter((element) => !element.children.length || element.tagName === "BUTTON")
      .map((element) => element.textContent),
  );
/** The names Sharing & access shows with pairing on, as sentences elsewhere give them. */
async function sharingNames() {
  remote = true;
  await show(SharingSettings);
  const names = namesShown();
  act(() => unmount());
  return names;
}

test("a sentence that sends people to a setting names it as its page shows it (PLX-2055)", async () => {
  // The account dialog's empty list, a paired browser's refusal, and Add computer's pairing steps.
  await show(ConnectRows);
  expect(document.body.textContent).toContain("Add one from Settings › Computers.");
  act(() => unmount());
  expect(browserSwitchOff()).toContain("Open in a browser on this network is off");
  await show(ConnectionSettings);
  expect(namesShown()).toContain("Computers");
  await click(button("Add computer"));
  await click(
    [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("On this network"),
    )!,
  );
  expect(document.querySelector("dialog[open]")!.textContent).toContain(
    "turn on Network access in Settings › Sharing & access and choose Pair a device.",
  );
  act(() => unmount());

  // The page itself: a name changed here and not there fails this test.
  const names = await sharingNames();
  for (const name of [
    "Sharing & access",
    "Network access",
    "Open in a browser on this network",
    "Pair a device",
  ])
    expect(names).toContain(name);
});

test("the phone's pairing steps name the page, switch and button as this page shows them (PLX-2055)", async () => {
  expect(pairSteps(t)).toContain(
    "open Settings › Sharing & access, turn on Network access and choose Pair a device.",
  );
  const names = await sharingNames();
  for (const name of ["Sharing & access", "Network access", "Pair a device"])
    expect(names).toContain(name);
});

test("Parallax on the web says what its publisher could read, and Browser link shows a link with no secret (0108)", async () => {
  const connectCard = () => document.querySelector('section[aria-label="Parallax Connect"]')!;
  const toggle = () =>
    connectCard().querySelector('[role="switch"][aria-label="Parallax on the web"]');
  // A plxd without the hosted client has no switch for it.
  await show(SharingSettings);
  expect(toggle()).toBeNull();
  act(() => unmount());

  relay = true;
  hostedClient = false;
  const link = "https://app.parallax.codes/#connect=alfEbFC1hWlmHpbBo55sMKZ0PQ_RqGqTzdoMYJy-m6o";
  window.parallax.browserLink = async () => ({ link });
  await show(SharingSettings);
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  expect(connectCard().textContent).toContain(
    "Whoever publishes that site could read every thread a browser opens.",
  );
  // Off, there's no link to show.
  expect((button("Show link") as HTMLButtonElement).disabled).toBe(true);
  expect(searchSettings("open in a browser from anywhere").map((r) => r.title)).toContain(
    "Open in a browser from anywhere",
  );

  await click(toggle()!);
  expect(request).toHaveBeenCalledWith("local", "host/settings/set", { hostedClient: true });
  await click(button("Show link"));
  const dialog = document.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain("Open in a browser from anywhere");
  expect(dialog.textContent).toContain("Allow it here only if all six digits match.");
  expect(dialog.textContent).toContain(link);
  expect(dialog.querySelector('svg[aria-label="QR code for the link"] path')).not.toBeNull();
});

test("a web browser is marked in Devices with access, and revoked like any device (0108)", async () => {
  const web = {
    id: "s-web",
    name: "Safari on iPad",
    createdAt: "2026-11-21T00:00:00Z",
    readOnly: true,
    hosted: true,
  };
  sessions = [{ id: "s1", name: "phone", createdAt: "2026-11-04T00:00:00Z" }, web];
  const revokeDevice = vi.fn(async (): Promise<RemoteSessionsResult | string> => ({
    sessions: [sessions[0]!],
    listening: true,
    pairing: false,
  }));
  window.parallax.revokeDevice = revokeDevice;
  await show(SharingSettings);
  const rows = [
    ...document.querySelectorAll('section[aria-label="Devices with access"] div.min-h-14'),
  ].filter((row) => /phone|Safari/.test(row.textContent));
  expect(rows.map((row) => row.textContent.includes("Web browser"))).toEqual([false, true]);
  // A browser signs in, so it isn't told to pair again.
  expect(rows[1]!.textContent).toContain("sign in from that browser again");
  expect(rows[1]!.textContent).not.toContain("pair it again");
  await click([...rows[1]!.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!);
  expect(revokeDevice).toHaveBeenCalledWith("s-web");
  expect(document.body.textContent).not.toContain("Safari on iPad");
});

test("revoking a lost laptop offers to cut off its computer and agents in the same step (0115)", async () => {
  const at = "2026-11-04T00:00:00Z";
  sessions = [
    { id: "s1", name: "laptop", createdAt: at },
    { id: "s2", name: "laptop agents", createdAt: at },
    { id: "s3", name: "phone", createdAt: at },
  ];
  relayHosts = [host("a", true), { ...host("b", false), name: "laptop" }, host("c", false)];
  const answer = { sessions: [sessions[2]!], listening: true, pairing: false };
  const revokeDevice = vi.fn(async (): Promise<RevokedDevice | string> => answer);
  window.parallax.revokeDevice = revokeDevice;
  await show(SharingSettings);
  const open = async (name: string) => {
    const row = [
      ...document.querySelectorAll('section[aria-label="Devices with access"] div.min-h-14'),
    ].find((each) => each.querySelector(".truncate")?.textContent === name)!;
    await click([...row.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!);
    return document.querySelector("dialog[open]")!;
  };
  const press = async (dialog: Element, label: string) =>
    click([...dialog.querySelectorAll("button")].find((b) => b.textContent === label)!);

  // Its name picks the computer, this one isn't offered, and the text says what isn't covered.
  let dialog = await open("laptop");
  expect(dialog.querySelector("select")!.value).toBe("b");
  expect([...dialog.querySelectorAll("option")].map((o) => o.value)).toEqual(["", "b", "c"]);
  for (const words of ["SSH keys", "Tailscale", "agents", "offline"])
    expect(dialog.textContent).toContain(words);
  expect(dialog.textContent).toContain("It also ends these sessions here: laptop agents.");
  expect(revokeDevice).not.toHaveBeenCalled();
  await press(dialog, "Revoke device only");
  expect(revokeDevice).toHaveBeenLastCalledWith("s1");

  revokeDevice.mockResolvedValue({ ...answer, stillListed: "the relay refused" });
  await show(SharingSettings);
  dialog = await open("laptop");
  await press(dialog, "Cut off everything");
  expect(revokeDevice).toHaveBeenLastCalledWith("s1", { computer: "b", sessions: ["s2"] });
  expect(document.querySelector("dialog[open]")).toBeNull();
  expect(document.body.textContent).toContain("the relay refused");

  // With another computer of that name, the user picks, and no session is taken for the lost one's.
  relayHosts = [
    host("a", true),
    ...["b", "c"].map((id) => ({ ...host(id, false), name: "laptop" })),
  ];
  await show(SharingSettings);
  dialog = await open("laptop");
  expect(dialog.querySelector("select")!.value).toBe("");
  await act(async () => {
    const select = dialog.querySelector("select")!;
    select.value = "b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(dialog.textContent).not.toContain("It also ends");
  expect(dialog.textContent).toContain("any other entry for that computer");
  await press(dialog, "Cut off everything");
  expect(revokeDevice).toHaveBeenLastCalledWith("s1", { computer: "b", sessions: [] });

  // A phone is none of the computers, so there's only Revoke.
  dialog = await open("phone");
  expect(dialog.querySelector("select")!.value).toBe("");
  expect(dialog.textContent).not.toContain("Cut off everything");
  await press(dialog, "Revoke");
  expect(revokeDevice).toHaveBeenLastCalledWith("s3");
});

test("Sharing says whether new devices get in by themselves, and revoking one makes them ask (0116)", async () => {
  relay = true;
  requireApproval = false;
  sessions = [{ id: "s1", name: "phone", createdAt: "2026-11-03T00:00:00Z" }];
  window.parallax.revokeDevice = async () => {
    // As plxd does with the removal.
    requireApproval = true;
    return { sessions: [], listening: true, pairing: false } as RevokedDevice;
  };
  await show(SharingSettings);
  // The switch is on the Parallax Connect page, for every computer at once.
  expect(
    document.querySelector('[role="switch"][aria-label="Require approval for new devices"]'),
  ).toBeNull();
  expect(document.body.textContent).toContain("reach this one by themselves");

  await click(button("Revoke"));
  const dialog = document.querySelector("dialog[open]")!;
  // It says so first, and how to undo a mistake.
  expect(dialog.textContent).toContain("they ask you before letting in another new device");
  expect(dialog.textContent).toContain("To add it again");
  await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!);
  expect(document.body.textContent).toContain("New devices need approval");
});

test("with the app signed out and plxd signed in, as after plx connect, Sharing has the Require approval switch", async () => {
  const toggle = () =>
    document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="Require approval for new devices"]',
    );
  // The Parallax Connect page, where the switch is otherwise, isn't there while signed out.
  profile = null;
  relay = true;
  requireApproval = false;
  await show(SharingSettings);
  expect(toggle()!.getAttribute("aria-checked")).toBe("false");
  expect(document.body.textContent).toContain("reach this one by themselves");
  await click(toggle()!);
  expect(requireApproval).toBe(true);
  expect(toggle()!.getAttribute("aria-checked")).toBe("true");
  unmount();
  // With no account in plxd either, nothing joins by itself, so there's nothing to switch.
  relay = false;
  requireApproval = undefined;
  await show(SharingSettings);
  expect(toggle()).toBeNull();
  unmount();
  profile = signedIn;
});

test("Sharing says new devices get in by themselves until plxd heard of the sign-out in the app, and again once it heard of the next sign-in (0116)", async () => {
  vi.useFakeTimers();
  try {
    relay = true;
    requireApproval = false;
    await show(SharingSettings);
    // Its switch is on the Parallax Connect page.
    const themselves = () => document.body.textContent!.includes("reach this one by themselves");
    expect(themselves()).toBe(true);
    const tell = (next: Profile | null) =>
      act(async () => {
        for (const listener of profileListeners) listener(next);
      });
    await tell(null);
    expect(themselves()).toBe(true);
    requireApproval = undefined;
    await pass(2000);
    expect(themselves()).toBe(false);
    expect(document.body.textContent).toContain("New devices need approval");

    await tell(signedIn);
    await pass(5000);
    expect(themselves()).toBe(false);
    requireApproval = false;
    await pass(2000);
    expect(themselves()).toBe(true);
    const reads = settingsReads();
    await pass(10_000);
    expect(settingsReads()).toBe(reads);
  } finally {
    vi.useRealTimers();
  }
});

test("a sign-in with its second step left offers it on Computers (0116)", async () => {
  profile = { ...signedIn, unfinished: true };
  const finishSignIn = vi.fn(async () => undefined);
  window.parallax.finishSignIn = finishSignIn;
  devices = [device("account:b", "macbook-b", { access: { step: "finishSignIn" } })];
  window.parallax.connectionState = async (id) =>
    id === "local"
      ? connected
      : { status: "failed", error: { reason: "refused", message: "no" }, retrying: false };
  await show(ConnectionSettings);
  const offers = [...document.querySelectorAll("button")].filter(
    (b) => b.textContent === "Finish signing in",
  );
  // Once, above the list. The computer that waits for it says so.
  expect(offers).toHaveLength(1);
  // Once: on its card, while the map has room only for the short status.
  expect(document.body.textContent!.split("Waiting for you to finish signing in")).toHaveLength(2);
  await click(offers[0]!);
  expect(finishSignIn).toHaveBeenCalledTimes(1);
  // One computer can take a code instead, quietly.
  const askAgain = vi.fn(async () => {});
  window.parallax.askAgain = askAgain;
  await click(button("Use a code instead"));
  expect(askAgain).toHaveBeenCalledWith("account:b");
});
