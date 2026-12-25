// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import { DevicesWithAccess, NetworkAccess, type LocalAccess } from "./LanSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test("the local HTTPS address needs browser access and a live listener, never a pairing request", async () => {
  const localWebUrls = vi.fn(async () => ["https://10.0.0.17:7341"]);
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  window.parallax = { localWebUrls } as unknown as typeof window.parallax;
  const el = document.createElement("div");
  const root = createRoot(el);
  const pair = vi.fn();
  const show = async (web: boolean, listening: boolean) => {
    const access = {
      connectedNow: true,
      on: true,
      web,
      status: { listening, fingerprint: "af".repeat(32) },
      pair,
    } as unknown as LocalAccess;
    await act(async () => root.render(<NetworkAccess access={access} connect={undefined} />));
  };
  try {
    await show(false, true);
    await show(true, false);
    expect(localWebUrls).not.toHaveBeenCalled();
    await show(true, true);
    expect(el.querySelector("code")?.textContent).toBe("https://10.0.0.17:7341");
    expect(el.querySelector('[aria-label="Certificate fingerprint"]')?.textContent).toContain(
      "AF AF",
    );
    const copy = [...el.querySelectorAll("button")].find((b) => b.textContent === "Copy link");
    await act(async () => copy!.click());
    expect(writeText).toHaveBeenCalledWith("https://10.0.0.17:7341");
    expect(pair).not.toHaveBeenCalled();
    await show(false, true);
    expect(el.querySelector("code")).toBeNull();
  } finally {
    act(() => root.unmount());
    writeText.mockRestore();
  }
});

test("only sessions whose host reports connection status have a live indicator", () => {
  const el = document.createElement("div");
  const root = createRoot(el);
  window.parallax = {} as typeof window.parallax;
  const sessions = [
    { id: "one", name: "Mini", connected: true },
    { id: "two", name: "Laptop", connected: false },
    { id: "three", name: "Desktop" },
  ].map((s) => ({ ...s, createdAt: "2026-11-21T00:00:00Z" }));
  const access = { sessions, connectedNow: true } as ComponentProps<
    typeof DevicesWithAccess
  >["access"];
  try {
    act(() => root.render(<DevicesWithAccess access={access} />));
    expect(el.textContent).toContain("MiniConnected");
    expect(el.textContent).toContain("LaptopDisconnected");
    expect(el.textContent).toContain("DesktopPaired");
  } finally {
    act(() => root.unmount());
  }
});

test("Tailscale access requires confirmation before allowing unpaired devices", async () => {
  window.parallax = {} as typeof window.parallax;
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const toggleTailscale = vi.fn();
  const access = { toggleTailscale } as unknown as LocalAccess;
  const connect = { on: false } as ComponentProps<typeof NetworkAccess>["connect"];
  try {
    act(() => root.render(<NetworkAccess access={access} connect={connect} />));
    const toggle = el.querySelector<HTMLButtonElement>('[aria-label="Tailscale"]')!;
    act(() => toggle.click());
    expect(toggleTailscale).not.toHaveBeenCalled();
    const dialog = document.querySelector("dialog[open]")!;
    expect(dialog.textContent).toContain("without pairing");
    const confirm = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent === "Give full access",
    );
    await act(async () => confirm!.click());
    expect(toggleTailscale).toHaveBeenCalledWith(true);
  } finally {
    act(() => root.unmount());
    el.remove();
  }
});
