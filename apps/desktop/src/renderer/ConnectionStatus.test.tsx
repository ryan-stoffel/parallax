// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, ParallaxBridge } from "../preload/bridge";
import {
  ConnectionStatus,
  offlineReason,
  statusLabel,
  useConnectedNow,
  useForgetRemoved,
  useShownConnections,
} from "./ConnectionStatus";
import { RECONNECT_GRACE_MS } from "./reconnectGrace";
import { WorkspaceMenu } from "./WorkspaceMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const connected: ConnectionState = {
  status: "connected",
  plxd: "1",
  protocol: 1,
  capabilities: {},
};
const connecting: ConnectionState = { status: "connecting" };

let root: Root | undefined;
let changed: (hostId: string, state: ConnectionState) => void;
let shown: (ConnectionState | undefined)[];
let real: boolean;

// As the phone's fleet reads its computers, and the desktop forgets a removed host.
function Hosts({ hosts }: { hosts: { id: string }[] }) {
  shown = useShownConnections(hosts.map((host) => host.id));
  real = useConnectedNow("a");
  useForgetRemoved(hosts);
  return null;
}

beforeEach(async () => {
  vi.useFakeTimers();
  const parallax: Partial<ParallaxBridge> = {
    connectionState: async () => connected,
    onConnectionState: (listener) => ((changed = listener), () => {}),
  };
  Object.assign(window, { parallax });
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<Hosts hosts={[{ id: "a" }]} />));
});
afterEach(() => {
  act(() => root?.unmount());
  vi.useRealTimers();
});

test("a drop shows as connected until its grace ends, and its real state after", async () => {
  expect(shown[0]).toEqual(connected);
  await act(async () => changed("a", connecting));
  await act(async () => void vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1));
  expect(shown[0]).toEqual(connected);
  await act(async () => void vi.advanceTimersByTime(1));
  expect(shown[0]).toEqual(connecting);
});

test("the footer and the workspace menu say what the computer's card says of a failed try (PLX-1996)", async () => {
  const message = "This computer can't reach Parallax Connect.";
  const attempt = { id: "f4092b4cdb1cc945", stage: "relay", reason: "timeout" } as const;
  window.parallax.connectionState = async () => ({
    status: "failed",
    retrying: false,
    error: { reason: "exited", message, attempt },
  });
  const page = document.createElement("div");
  await act(async () => {
    root!.unmount();
    root = createRoot(page);
    root.render(
      <>
        <ConnectionStatus hostId="mini" />
        <WorkspaceMenu
          hosts={[{ id: "mini", name: "mac-mini" }]}
          onChange={() => {}}
          onAdd={() => {}}
        />
      </>,
    );
  });
  expect(page.querySelector('[role="status"]')!.textContent).toContain(message);
  const opened = Object.assign(new Event("toggle"), { newState: "open" });
  await act(async () => void page.querySelector('[popover="auto"]')!.dispatchEvent(opened));
  expect(page.querySelector('[role="menu"]')!.textContent).toContain(`Can't connect: ${message}`);
});

test("a restart for an update shows as Updating, while the real state stays down", async () => {
  await act(async () => changed("a", { status: "connecting", updating: true }));
  expect(statusLabel(shown[0]!)).toBe("Updating…");
  expect(offlineReason(shown[0])).toBe("Parallax is restarting for an update…");
  expect(real).toBe(false);
  await act(async () => changed("a", connected));
  expect(shown[0]).toEqual(connected);
  expect(real).toBe(true);
});

test("a removed host added back is a first connect, shown at once", async () => {
  await act(async () => root!.render(<Hosts hosts={[]} />));
  // As main answers while the host has no connection.
  window.parallax.connectionState = () => Promise.reject(new Error("unknown host"));
  await act(async () => root!.render(<Hosts hosts={[{ id: "a" }]} />));
  await act(async () => changed("a", connecting));
  expect(shown[0]).toEqual(connecting);
});
