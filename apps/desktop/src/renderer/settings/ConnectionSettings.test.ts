import { expect, test } from "vite-plus/test";

import type { ConnectionState } from "../../preload/bridge";
import { plxdFix } from "./ConnectionSettings";
import { computerStatus } from "./ConnectSettings";
import { routeKind } from "./Routes";

const APP = "2610.10903.13317-nightly";
const connected = (plxd: string) => ({ status: "connected", plxd }) as ConnectionState;
const failed = (error: object) =>
  ({
    status: "failed",
    retrying: false,
    error: { reason: "exited", message: "", ...error },
  }) as ConnectionState;

test("offers to install plxd where none was found, and to update an older one", () => {
  expect(plxdFix(failed({ reason: "notFound", exitCode: 127 }), APP)).toBe("install");
  expect(plxdFix(connected("2610.10704.12709-nightly"), APP)).toBe("update");
  expect(plxdFix(connected("2609.13017.14512"), APP)).toBe("update");
  // A cargo build's placeholder.
  expect(plxdFix(connected("0.1.0"), APP)).toBe("update");
  // An older plxd that refused the handshake.
  expect(plxdFix(failed({ reason: "incompatibleProtocol", plxd: "2610.10704.12709" }), APP)).toBe(
    "update",
  );
  // A nightly is older than the standard release of the same commit.
  expect(plxdFix(connected("2610.10903.13317-nightly"), "2610.10903.13317")).toBe("update");
});

test("offers nothing for a plxd as new as the app, another failure, or a development build", () => {
  expect(plxdFix(connected(APP), APP)).toBeUndefined();
  expect(plxdFix(connected("2610.10903.13318-nightly"), APP)).toBeUndefined();
  expect(plxdFix(connected("2610.10903.13317"), APP)).toBeUndefined();
  expect(plxdFix(failed({ exitCode: 255 }), APP)).toBeUndefined();
  expect(plxdFix({ status: "connecting" }, APP)).toBeUndefined();
  expect(plxdFix(failed({ reason: "notFound", exitCode: 127 }), "0.0.0-local")).toBeUndefined();
  expect(plxdFix(connected("0.1.0"), undefined)).toBeUndefined();
});

test("a computer's card says how it's connected, and under that the one thing wrong with it", () => {
  const up = connected(APP);
  const down = failed({ message: "The relay refused the stream." });
  // Connected, with how it's reached.
  expect(computerStatus({ kind: "account", state: up, route: "192.168.1.20:7341" })).toEqual({
    tone: "on",
    text: "Connected · Same network",
  });
  expect(computerStatus({ kind: "account", state: up, route: "relay:abc" }).text).toBe(
    "Connected · Through Parallax Connect",
  );
  // Its messages left the relay for a faster way (0118).
  const faster = { kind: "account", state: up, route: "relay:abc" } as const;
  expect(computerStatus({ ...faster, carried: "udp" }).text).toBe(
    "Connected · Fast route through Parallax Connect",
  );
  expect(computerStatus({ ...faster, carried: "direct" }).text).toBe("Connected · Direct");
  expect(computerStatus({ kind: "lan", state: up }).text).toBe("Connected");
  expect(computerStatus({ kind: "lan", state: up, route: "192.168.1.20:7341" }).text).toBe(
    "Connected · Same network",
  );
  expect(computerStatus({ kind: "lan", state: up, route: "100.64.1.1:7341" }).text).toBe(
    "Connected · Tailscale",
  );
  expect(computerStatus({ kind: "lan", state: up, route: "relay:abc" }).text).toBe(
    "Connected · Through Parallax Connect",
  );
  expect(computerStatus({ kind: "account", state: up, route: "203.0.113.9:7341" }).text).toBe(
    "Connected · Direct",
  );
  expect(computerStatus({ kind: "ssh", state: up, destination: "ryan@devbox" }).text).toBe(
    "Connected · SSH · ryan@devbox",
  );
  // One that was connected and went to sleep says so, not Connecting… for as long as it's off.
  expect(
    computerStatus({
      kind: "account",
      state: { status: "connecting" },
      offline: true,
      name: "mini",
    }),
  ).toEqual({
    tone: "off",
    text: "Not reachable",
    problem:
      "mini may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
    need: "retry",
  });
  expect(computerStatus({ kind: "account", state: up, offline: true }).tone).toBe("on");
  // Off in this app, whatever else is true of it.
  expect(computerStatus({ kind: "tailnet", enabled: false, state: up })).toEqual({
    tone: "off",
    text: "Off, with no connection or threads here",
  });
  // An account computer still joining can't be used until its code is in, a code is compared, or
  // a request is sent again: a red line with that one action.
  expect(computerStatus({ kind: "account", access: { step: "needsCode" } })).toEqual({
    tone: "error",
    text: "Not connected",
    problem: "Needs its setup code",
    need: "code",
  });
  expect(
    computerStatus({ kind: "account", access: { step: "compare", code: "482913" } }),
  ).toMatchObject({ tone: "error", problem: "Allow it if it shows 482 913", need: "compare" });
  expect(
    computerStatus({ kind: "account", access: { step: "ask", why: "Denied on studio" } }),
  ).toMatchObject({ tone: "error", problem: "Denied on studio", need: "askAgain" });
  // Asleep, offline and Parallax Connect off there look the same from here: it names them all, with
  // Try again.
  const asleep = {
    tone: "off",
    text: "Not reachable",
    problem:
      "studio may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
    need: "retry",
  };
  const studio = { kind: "account", name: "studio" } as const;
  // One that also needs its code doesn't reconnect by itself, and says so.
  expect(computerStatus({ ...studio, access: { step: "needsCode", offline: true } })).toEqual({
    ...asleep,
    problem: `${asleep.problem} Then it needs its setup code.`,
  });
  expect(computerStatus({ ...studio, state: down, access: { step: "offline" } })).toEqual(asleep);
  // Waiting on this computer's sign-in, which is offered once above the list. Its own action is
  // the quiet way around it, a code.
  expect(computerStatus({ ...studio, access: { step: "finishSignIn" } })).toEqual({
    tone: "off",
    text: "Not connected",
    problem: "Waiting for you to finish signing in",
    need: "useCode",
  });
  // One that needs an update says so, with the update as its action.
  const old = failed({ reason: "incompatibleProtocol", message: "plxd 2611.1 is too old." });
  expect(computerStatus({ ...studio, state: old })).toEqual({
    tone: "error",
    text: "Not connected",
    problem: "studio needs an update to work with this version of Parallax.",
    need: "updateNow",
  });
  // This app reaches it, and it can't come back through Parallax Connect.
  const off = { title: "Parallax Connect is off on macbook", cuts: "in" } as const;
  expect(computerStatus({ ...studio, state: up, route: "relay:abc", here: off })).toEqual({
    tone: "warn",
    text: "You can use it from here · Through Parallax Connect",
    problem: "studio can reach this computer only on the same network.",
  });
  // With Network access off too, plxd listens on no network.
  expect(
    computerStatus({ ...studio, state: up, route: "relay:abc", here: { ...off, closed: true } })
      .problem,
  ).toBe("studio can't reach this computer.");
  // The connection map says Connected, and its orange line says the rest.
  expect(
    computerStatus({ ...studio, state: up, route: "relay:abc", here: off, brief: true }),
  ).toMatchObject({ tone: "warn", text: "Connected" });
  expect(computerStatus({ kind: "tailnet", state: up, brief: true }).text).toBe("Connected");
  // Nothing on the account works from here: the card names this computer's trouble. One that
  // waits for the user keeps its code and its button, which work on this network all the same.
  const out = { title: "Can't reach Parallax Connect", cuts: "both" } as const;
  expect(
    computerStatus({ ...studio, here: out, access: { step: "compare", code: "731905" } }),
  ).toMatchObject({ problem: "Allow it if it shows 731 905", need: "compare" });
  expect(computerStatus({ ...studio, here: out, access: { step: "needsCode" } }).need).toBe("code");
  expect(
    computerStatus({ ...studio, here: out, access: { step: "ask", why: "Denied on studio" } }).need,
  ).toBe("askAgain");
  expect(computerStatus({ ...studio, here: out, access: { step: "offline" } })).toEqual({
    tone: "off",
    text: "Not connected",
    problem: "Can't reach Parallax Connect",
  });
  const signedOut = { title: "Sign in to connect your computers", cuts: "both" } as const;
  expect(computerStatus({ ...studio, state: down, here: signedOut })).toEqual({
    tone: "off",
    text: "Not connected",
    problem: "Sign in to connect your computers",
  });
  // An SSH host: no plxd or a login to give, in red, and an older plxd that still works, in amber.
  const ssh = { kind: "ssh", destination: "ryan@devbox" } as const;
  expect(computerStatus({ ...ssh, state: down, fix: "install" })).toEqual({
    tone: "error",
    text: "Disconnected · SSH · ryan@devbox",
    problem: "Parallax isn't installed there yet",
    need: "install",
  });
  expect(computerStatus({ ...ssh, state: up, fix: "update" })).toEqual({
    tone: "warn",
    text: "Connected · SSH · ryan@devbox",
    problem: "It needs an update to work with this version of Parallax",
    need: "update",
  });
  expect(computerStatus({ ...ssh, state: down, fix: "update" }).tone).toBe("error");
  expect(computerStatus({ ...ssh, state: down, canSignIn: true })).toMatchObject({
    tone: "error",
    problem: "Needs you to sign in",
    need: "signIn",
  });
  // A Tailscale device the account can't reach yet works, and wants attention.
  expect(computerStatus({ kind: "tailnet", state: up, tailnetOnly: true })).toEqual({
    tone: "warn",
    text: "Connected · Tailscale",
    problem: "Only on Tailscale",
    need: "reach",
  });
  // Anything else that failed says why in full, and asks for nothing.
  expect(computerStatus({ ...ssh, state: down })).toEqual({
    tone: "error",
    text: "Disconnected · SSH · ryan@devbox",
    problem: "The relay refused the stream.",
  });
  expect(computerStatus({ kind: "account" })).toEqual({ tone: "off", text: "Connecting…" });
});

test("a route is named for the kind of address it is", () => {
  expect(routeKind("relay:abc")).toBe("Parallax Connect");
  expect(routeKind("192.168.1.20:7341")).toBe("Same network");
  expect(routeKind("10.0.0.12")).toBe("Same network");
  expect(routeKind("studio.local:7341")).toBe("Same network");
  expect(routeKind("100.101.12.9:7341")).toBe("Tailscale");
  expect(routeKind("studio.tail1234.ts.net:7341")).toBe("Tailscale");
  expect(routeKind("[fd7a:115c:a1e0::1]:7341")).toBe("Tailscale");
  // 100.x outside Tailscale's range, a public name, and a private IPv6 address.
  expect(routeKind("100.1.2.3:7341")).toBe("Direct");
  expect(routeKind("box.example.com:7400")).toBe("Direct");
  expect(routeKind("[fd00::12]:7341")).toBe("Same network");
});

test("a failed try's reason is the card's sentence, and one the app can act on keeps its button (PLX-1996)", () => {
  const stopped = (stage: string, reason: string, more: object = {}) =>
    computerStatus({
      kind: "account",
      name: "mac-mini",
      state: failed({
        message: "exit status 1",
        attempt: { id: "f4092b4cdb1cc945", stage, reason },
        ...more,
      }),
    });
  // An older plxd over there is updated from here, as when the handshake itself says so.
  expect(stopped("session", "incompatible")).toMatchObject({
    text: "Not connected",
    need: "updateNow",
  });
  expect(stopped("relay", "clock").problem).toBe(
    "This computer's clock is wrong. Set its date and time, then try again.",
  );
  // What couldn't be reached depends on how far the try got.
  expect(stopped("relay", "timeout").problem).toBe(
    "This computer can't reach Parallax Connect. Check its internet connection.",
  );
  expect(stopped("stream", "timeout").problem).toBe(stopped("stream", "offline").problem);
  expect(stopped("stream", "offline").problem).toContain("mac-mini may be asleep");
  // A reason with no sentence of its own keeps the error's.
  expect(stopped("session", "failed").problem).toBe("exit status 1");
  expect(stopped("session", "failed", { message: "" }).problem).toBe(
    "Something went wrong while connecting to mac-mini.",
  );
});
