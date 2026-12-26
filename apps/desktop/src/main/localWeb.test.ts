import { expect, test } from "vite-plus/test";

import { localWebUrls } from "./localWeb";

test("the browser uses plxd's HTTPS port and brackets bare IPv6 addresses", () => {
  expect(localWebUrls(["192.168.1.20", "100.66.0.1:9451", "fd12::2", "[fc00::b]:7443"])).toEqual([
    "https://192.168.1.20:7341",
    "https://100.66.0.1:9451",
    "https://[fd12::2]:7341",
    "https://[fc00::b]:7443",
  ]);
});

test("a relay id, public address, loopback, hostname or invalid port never becomes a browser link", () => {
  expect(
    localWebUrls([
      "relay:id",
      "8.8.8.8",
      "127.0.0.1",
      "::1",
      "0.0.0.0",
      "::",
      "fe80::1",
      "example.com",
      "10.0.0.1:0",
      "10.0.0.1@evil.com",
    ]),
  ).toEqual([]);
});
