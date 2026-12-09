// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import { ProfileButton } from "./ProfileMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popover API.
HTMLElement.prototype.hidePopover = () => {};

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

/** The Profile menu's items, signed out, on `bridge` over what every client's bridge answers. */
async function items(bridge: Partial<ParallaxBridge>) {
  const parallax: Partial<ParallaxBridge> = {
    platform: "web",
    onProfile: (listener) => (listener(null), () => {}),
    ...bridge,
  };
  Object.assign(window, { parallax });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<ProfileButton listed={[]} onOpenSettings={() => {}} />));
  return [...host.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
}

test("the hosted client's Profile menu offers Sign out, which signs the browser out", async () => {
  const signOut = vi.fn(async () => {});
  const menu = await items({ computers: async () => [], signOut });
  expect(menu.map((item) => item.textContent)).toEqual(["Settings", "Sign out"]);
  // It has no account to show, and no sign-in to offer.
  expect(document.body.textContent).not.toContain("Sign in");

  await act(async () => menu[1]!.click());
  expect(signOut).toHaveBeenCalledTimes(1);
});

test("a signed-out app's Profile menu offers Sign in, not Sign out", async () => {
  const menu = await items({});
  expect(menu.map((item) => item.textContent)).toEqual([
    "Settings",
    "Sign in",
    "Create an account",
  ]);
});
