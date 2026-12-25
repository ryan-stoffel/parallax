import { BlockList, isIP } from "node:net";

import { parseRoute } from "../preload/routeList";

// Addresses useful to another computer. A link-local IPv6 URL would also need the
// browser's local interface scope, which this computer can't supply.
const local = new BlockList();
local.addSubnet("10.0.0.0", 8);
local.addSubnet("172.16.0.0", 12);
local.addSubnet("192.168.0.0", 16);
local.addSubnet("169.254.0.0", 16);
local.addSubnet("100.64.0.0", 10);
local.addSubnet("fc00::", 7, "ipv6");

/** The local listener's copyable HTTPS addresses from plxd's direct routes. */
export function localWebUrls(routes: string[]): string[] {
  return routes.flatMap((address) => {
    const parsed = parseRoute(address);
    if ("error" in parsed) return [];
    const route = parsed.route;
    const ip = route.startsWith("[") ? route.slice(1, route.indexOf("]")) : route.split(":")[0]!;
    const family = isIP(ip);
    return family && local.check(ip, family === 6 ? "ipv6" : "ipv4") ? [`https://${route}`] : [];
  });
}
