// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import type { HostedComputer, ParallaxBridge } from "../../preload/bridge";
import { ConnectionSettings } from "./ConnectionSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const computer = (hostId: string, name: string, more: Partial<HostedComputer> = {}) => ({
  hostId,
  name,
  online: true,
  current: false,
  signIn: false,
  ...more,
});

test("the hosted client's Computers offers its other computers and says why one signs in again", async () => {
  const openComputer = vi.fn(async () => {});
  window.parallax = {
    computers: async () => [
      computer("b", "build box", { signIn: true }),
      computer("o", "old mini", { online: false }),
      computer("s", "studio", { current: true }),
    ],
    openComputer,
  } as unknown as ParallaxBridge;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<ConnectionSettings />));

  const card = (id: string) => document.querySelector(`li[data-device="${id}"]`)!;
  expect(card("s").textContent).toContain("Open in this page");
  expect(card("s").querySelector("button")).toBeNull();
  expect(card("o").querySelector("button")!.disabled).toBe(true);
  expect(document.body.textContent).toContain(
    "Each computer takes only a sign-in made within the last minute",
  );

  const open = card("b").querySelector("button")!;
  expect(open.textContent).toBe("Sign in and open");
  await act(async () => open.click());
  expect(openComputer).toHaveBeenCalledWith("b");
  act(() => root.unmount());
});
