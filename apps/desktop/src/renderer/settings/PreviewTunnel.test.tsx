// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../../preload/bridge";
import { PreviewTunnel } from "./PreviewTunnel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("shares only a port here and opens a connected computer's grant by id", async () => {
  const sessions = [
    { id: "selected", name: "laptop", createdAt: "2026-12-01T00:00:00Z", canPreview: true },
    { id: "unapproved", name: "laptop", createdAt: "2026-12-01T00:00:01Z" },
  ];
  const grant = { sessionId: "selected", id: "preview1", port: 5173, remainingMs: 30000 };
  const request = vi.fn(async (host: string, _method: string, { action }: { action: string }) => ({
    result: host === "account:mini" || action === "start" ? { preview: grant } : {},
    logId: "log",
  }));
  const openPreviewTunnel = vi.fn(async () => true);
  window.parallax = {
    request: request as unknown as ParallaxBridge["request"],
    openPreviewTunnel,
    onConnectionState: () => () => {},
    connectionState: async () => ({
      status: "connected",
      plxd: "1",
      protocol: 1,
      capabilities: { previewTunnel: {} },
    }),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const view = document.createElement("div");
  const root = createRoot(view);
  const hosts = ["local", "account:mini", "ssh:other"].map((id) => ({ id, name: id }));
  const button = (name: string) =>
    [...view.querySelectorAll("button")].find((b) => b.textContent === name)!;
  try {
    await act(async () =>
      root.render(<PreviewTunnel hosts={hosts} sessions={sessions} published />),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(button("Share").disabled).toBe(true);
    await act(async () => button("Open").click());
    expect(openPreviewTunnel).toHaveBeenCalledWith("account:mini", grant.id);
    await act(async () => {
      const input = view.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "5173",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Share").disabled).toBe(true);
    const picker = view.querySelector("select")!;
    expect([...picker.options].map((o) => o.value)).toEqual(["", "selected"]);
    await act(async () => {
      picker.value = "selected";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Share").click());
    expect(request).toHaveBeenCalledWith("local", "preview/share", {
      action: "start",
      port: 5173,
      sessionId: "selected",
    });
    await act(async () => button("Stop").click());
    expect(request).toHaveBeenCalledWith("local", "preview/share", { action: "stop" });
  } finally {
    act(() => root.unmount());
  }
});
