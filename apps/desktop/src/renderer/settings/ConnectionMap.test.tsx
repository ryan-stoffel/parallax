// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../../preload/bridge";
import { ConnectionMap } from "./ConnectionMap";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("only live connections show routes, and folding or paging the map keeps card order", async () => {
  const connectionState = vi.fn(async () => ({
    status: "connected" as const,
    protocol: 1,
    plxd: "0.4.0",
    capabilities: {},
  }));
  window.parallax = {
    connectionState,
    onConnectionState: () => () => {},
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const select = vi.fn();
  const computer = (id: string, idle?: string) => ({
    id,
    name: id,
    idle,
    icon: null,
    route: "SSH",
  });
  try {
    await act(async () => {
      root.render(
        <ConnectionMap
          here={{ name: "here", icon: null }}
          computers={[
            computer("one"),
            computer("two", "Off"),
            computer("three", "Needs approval"),
            computer("four", "Offline"),
            computer("five"),
          ]}
          onSelect={select}
        />,
      );
    });
    const button = (name: string) =>
      document.querySelector<HTMLButtonElement>(`button[title="${name}"]`)!;
    expect(connectionState.mock.calls).toEqual([["one"]]);
    expect(button("one").textContent).toContain("Connected · SSH");
    expect(button("two").textContent).toContain("Off");
    expect(button("three").textContent).not.toContain("SSH");
    expect(button("four").textContent).toContain("Offline");
    await act(async () => button("Next").click());
    act(() => button("five").click());
    expect(select).toHaveBeenCalledWith(4);
    const toggle = document.querySelector<HTMLButtonElement>("button[aria-controls]")!;
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden).toBe(true);
  } finally {
    act(() => root.unmount());
    document.body.innerHTML = "";
  }
});
