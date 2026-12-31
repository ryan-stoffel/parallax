import type { NetworkInterfaceInfo } from "node:os";

import { expect, test } from "vite-plus/test";

import { isPublic } from "./publicAddress";

const own = [
  { address: "203.0.113.7", family: "IPv4" },
  { address: "2606:4700::7", family: "IPv6" },
] as NetworkInterfaceInfo[];

// All but the last line are plxd's own test's (daemon/src/public_proxy.rs), which has the same rules.
const local = `
  127.0.0.1 10.1.2.3 172.20.0.1 192.168.1.1 169.254.169.254 100.64.0.1 0.0.0.0 224.0.0.1
  255.255.255.255 ::1 :: ::ffff:127.0.0.1 ::ffff:169.254.169.254 64:ff9b::a9fe:a9fe
  2002:c0a8:0101::1 fd00::1 fe80::1 2001:0:1::1 203.0.113.7
  ::ffff:203.0.113.7 64:ff9b::cb00:7107 2606:4700::7 fe80::1%en0 none`;
test.each(local.trim().split(/\s+/))("%s is this computer's or its networks'", (address) => {
  expect(isPublic(address, own)).toBe(false);
});

test.each(["93.184.216.34", "2606:2800:220:1::1", "64:ff9b::5db8:d822", "::ffff:8.8.8.8"])(
  "%s is public",
  (address) => {
    expect(isPublic(address, own)).toBe(true);
  },
);
