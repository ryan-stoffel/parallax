// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge, Profile } from "../../preload/bridge";
import type { HereFacts } from "../connectHealth";
import * as notifications from "../notifications";
import { ConnectTroubles } from "./ConnectTroubles";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let linked: boolean;
const profile = { name: "Ryan", firstName: "Ryan", lastName: "", email: "ryan@example.com" };
const here: HereFacts = { name: "MacBook", profile: profile as Profile, online: true };
const bridge = {
  retry: vi.fn(async () => {}),
  discoverAccount: vi.fn(async () => {}),
  startServiceNow: vi.fn(async (): Promise<string | undefined> => undefined),
  openLocalNetworkSettings: vi.fn(async () => {}),
  relayHosts: vi.fn(async (): Promise<unknown[] | string> => []),
  request: vi.fn(async () => ({ result: { sessions: [], relay: { connected: linked } } })),
};
const seen = vi.spyOn(notifications, "notify");

beforeEach(() => {
  vi.clearAllMocks();
  linked = false;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  window.parallax = bridge as unknown as ParallaxBridge;
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const show = (facts: Partial<HereFacts>, props: { onComputers?: () => void } = {}) => {
  const onSignIn = vi.fn();
  act(() =>
    root.render(<ConnectTroubles here={{ ...here, ...facts }} onSignIn={onSignIn} {...props} />),
  );
  return onSignIn;
};
const click = (name: string) =>
  act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click(),
  );
const buttons = () => [...document.querySelectorAll("button")].map((b) => b.textContent);

test("signed out offers Sign in, and plxd's own web client, which can't, gets no row", async () => {
  const onSignIn = show({ profile: null });
  await click("Sign in");
  expect(onSignIn).toHaveBeenCalledOnce();
  window.parallax = { ...bridge, web: true } as unknown as ParallaxBridge;
  show({ profile: null });
  expect(document.body.textContent).toBe("");
});

test("Try again says when this computer is still out of reach, and nothing once it's back", async () => {
  show({ connect: true, linked: false, linkProblem: "no route" });
  await click("Try again");
  expect(bridge.retry).toHaveBeenCalledWith("local");
  expect(bridge.discoverAccount).toHaveBeenCalledOnce();
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    tone: "error",
    title: "Still out of reach",
    body: "MacBook can't get to Parallax Connect",
  });
  seen.mockClear();
  linked = true;
  await click("Try again");
  expect(seen).not.toHaveBeenCalled();
});

test("a pause says that work here continues, and Try again that it's still paused", async () => {
  show({ notice: "paused" });
  expect(document.body.textContent).toContain(
    "Parallax Connect is pausedWork on this computer and on the same network continues. Your other computers reconnect by themselves once it's back.",
  );
  bridge.relayHosts.mockResolvedValueOnce("Parallax Connect is paused");
  await click("Try again");
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    title: "Still out of reach",
    body: "Parallax Connect is paused",
  });
  seen.mockClear();
  await click("Try again");
  expect(seen).not.toHaveBeenCalled();
});

test("Fix now says it stops running agents before it does, and says when it couldn't", async () => {
  show({ localNetwork: "service" });
  await click("Fix now");
  expect(bridge.startServiceNow).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(
    "This stops the agents running on MacBook. The background service keeps running after you quit Parallax.",
  );
  await click("Cancel");
  expect(buttons()).toEqual(["Fix now"]);
  await click("Fix now");
  bridge.startServiceNow.mockResolvedValueOnce("Parallax couldn't start its service.");
  await click("Stop them and fix");
  expect(seen.mock.calls.at(-1)![0]).toMatchObject({
    title: "Couldn't fix the local network",
    body: "Parallax couldn't start its service.",
  });
  // Still asking, so the next click tries again. While it works there's no Cancel: the agents
  // are already stopping, and one disabled button says so.
  const working = Promise.withResolvers<string | undefined>();
  bridge.startServiceNow.mockReturnValueOnce(working.promise);
  await click("Stop them and fix");
  expect(bridge.startServiceNow).toHaveBeenCalledTimes(2);
  expect(buttons()).toEqual(["Stopping agents and fixing…"]);
  expect(document.querySelector("button")!.disabled).toBe(true);
  await act(async () => working.resolve(undefined));
  expect(buttons()).toEqual(["Fix now"]);
});

test("a blocked Local Network opens System Settings, and a full account leads to the list", async () => {
  show({ localNetwork: "denied" });
  await click("Open System Settings");
  expect(bridge.openLocalNetworkSettings).toHaveBeenCalledOnce();
  const full = { connect: false, listed: { count: 10, here: false } };
  show(full);
  expect(buttons()).toEqual([]);
  const onComputers = vi.fn();
  show(full, { onComputers });
  await click("Choose one to remove");
  expect(onComputers).toHaveBeenCalledOnce();
});
