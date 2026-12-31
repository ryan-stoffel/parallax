// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState } from "../preload/bridge";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let state: object;
let answer: object;
const request = vi.fn(async () => answer);
let root: Root;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  request.mockClear();
  state = { status: "connected", capabilities: { localhostSites: {} } };
  answer = { result: { on: true, ports: [{ port: 5173, process: "node" }] } };
  const connectionState = async () => state as ConnectionState;
  window.parallax = {
    request,
    connectionState,
    onConnectionState: () => () => {},
  } as unknown as typeof window.parallax;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

async function show({ watching = true, onOpen = (_url: string) => {} } = {}) {
  const { RemoteSites } = await import("./RemoteSites");
  const remote = { hostId: "ssh:mini", name: "Mini", folder: "/work/app" };
  await act(async () =>
    root.render(<RemoteSites remote={remote} watching={watching} onOpen={onOpen} />),
  );
  await act(async () => {});
  return document.body.textContent;
}

test("a new tab lists the thread's servers while it shows, and a click opens one", async () => {
  const onOpen = vi.fn();
  expect(await show({ onOpen })).toContain("Running on Mini");
  expect(request).toHaveBeenCalledWith("ssh:mini", "port/list", { folder: "/work/app" });
  act(() => document.querySelector<HTMLButtonElement>("li button")!.click());
  expect(onOpen).toHaveBeenCalledWith("http://localhost:5173/");

  // plxd looks for them only when asked, so a tab behind another doesn't ask.
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(request).toHaveBeenCalledTimes(2);
  await show({ watching: false, onOpen });
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(request).toHaveBeenCalledTimes(2);
});

test("without a list, a new tab says why", async () => {
  answer = { result: { on: true, ports: [] } };
  expect(await show()).toContain("No servers running in this thread");
  answer = { result: { on: false, ports: [] } };
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(document.body.textContent).toContain("Localhost sites are off on Mini");
  answer = { error: { code: -32000, message: "no", data: { kind: "readOnly" } } };
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(document.body.textContent).toContain("read-only on Mini");
});

test("once sites used their share of the day, a new tab says so and stops asking", async () => {
  answer = { error: { code: -32000, message: "no", data: { kind: "localhostSitesLimit" } } };
  expect(await show()).toContain("Localhost sites on Mini reached today's limit");
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(request).toHaveBeenCalledOnce();
});

test.each([
  [{ status: "connected", capabilities: {} }, "Mini needs an update"],
  [{ status: "failed", error: {}, retrying: true }, "Mini isn't connected"],
])("a computer that can't answer isn't asked (%#)", async (current, text) => {
  state = current;
  expect(await show()).toContain(text);
  expect(request).not.toHaveBeenCalled();
});
