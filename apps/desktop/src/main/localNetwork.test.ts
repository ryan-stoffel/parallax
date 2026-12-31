import { expect, test } from "vite-plus/test";

import { gatewayIn, isLocalRoute, localNetworkOf } from "./localNetwork";

const refused = { ok: false, stderr: "no route answered: No route to host (os error 65)", ms: 80 };
const absent = { ...refused, ms: 3_200 };
const down = { ok: false, stderr: "no route answered: Host is down (os error 64)", ms: 90 };

test("a block needs the router refused at once too, and says which cause it is", () => {
  const mac = { platform: "darwin", lan: refused, router: refused } as const;
  expect(localNetworkOf({ ...mac, underService: false })).toBe("service");
  expect(localNetworkOf({ ...mac, underService: true })).toBe("denied");
  expect(localNetworkOf(mac)).toBe("unknown");
});

test("the same address range on another network isn't a block", () => {
  const away = { platform: "darwin", underService: true };
  // The router answers, or refuses the port: plxd is on the network, the computer isn't.
  expect(localNetworkOf({ ...away, lan: refused, router: { ok: true } })).toBe("unknown");
  expect(localNetworkOf({ ...away, lan: refused, router: down })).toBe("unknown");
  expect(localNetworkOf({ ...away, lan: refused })).toBe("unknown");
  expect(localNetworkOf({ ...away, lan: absent, router: refused })).toBe("unknown");
  expect(localNetworkOf({ ...away, lan: down, router: refused })).toBe("unknown");
});

test("a same-network route that answers is allowed, and only macOS is judged", () => {
  expect(localNetworkOf({ platform: "darwin", lan: { ok: true } })).toBe("allowed");
  const linux = { platform: "linux", lan: refused, router: refused, underService: true };
  expect(localNetworkOf(linux)).toBe("unknown");
});

test("reads the router and tells a private address", () => {
  expect(gatewayIn("   route to: default\n    gateway: 192.168.1.1\n  interface: en0\n")).toBe(
    "192.168.1.1",
  );
  expect(gatewayIn("route: writing to routing socket: not in table")).toBeUndefined();
  expect(isLocalRoute("192.168.1.20:7821")).toBe(true);
  expect(isLocalRoute("203.0.113.9:7821")).toBe(false);
});
