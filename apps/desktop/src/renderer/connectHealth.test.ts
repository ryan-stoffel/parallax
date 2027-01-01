import { expect, test } from "vite-plus/test";

import { hereTroubles, routeWords, type HereFacts } from "./connectHealth";

const profile = { name: "Ryan", firstName: "Ryan", lastName: "", email: "ryan@example.com" };
const well: HereFacts = { name: "macbook", profile, online: true, connect: true, linked: true };
const fixes = (facts: Partial<HereFacts>) =>
  hereTroubles({ ...well, ...facts }).map(({ id, fix, cuts }) => [id, fix, cuts]);

test("a computer that's signed in, on and online has nothing wrong", () => {
  expect(hereTroubles(well)).toEqual([]);
  // Unknown isn't a block: it shows nothing.
  expect(fixes({ localNetwork: "unknown" })).toEqual([]);
});

test("each state names what's wrong and the one action that fixes it", () => {
  expect(fixes({ online: false })).toEqual([["noInternet", "retry", "both"]]);
  expect(fixes({ profile: null })).toEqual([["signedOut", "signIn", "both"]]);
  expect(fixes({ profile: null, expired: true })).toEqual([["signInExpired", "signIn", "both"]]);
  expect(fixes({ notice: "relay" })).toEqual([["outage", undefined, "both"]]);
  expect(fixes({ notice: "paused" })).toEqual([["outage", "retry", "both"]]);
  expect(fixes({ connect: false })).toEqual([["connectOff", "turnOn", "in"]]);
  expect(fixes({ connect: false, listed: { count: 10, here: false } })).toEqual([
    ["tooMany", "removeComputer", "in"],
  ]);
  expect(fixes({ notice: "notListed" })).toEqual([["notListed", "setUpAgain", "in"]]);
  expect(fixes({ linked: false, linkProblem: "timed out" })).toEqual([
    ["notOnline", "retry", "in"],
  ]);
  expect(fixes({ localNetwork: "service" })).toEqual([["localNetwork", "startService", "slow"]]);
  expect(fixes({ localNetwork: "denied" })).toEqual([["localNetwork", "networkSettings", "slow"]]);
  expect(fixes({ profile: { ...profile, unfinished: true } })).toEqual([
    ["finishSignIn", "finishSignIn", "some"],
  ]);
});

test("a cause hides what it explains, and the Local Network block is listed beside it", () => {
  // Signed out, Connect is off too, and only the sign-in is asked for.
  expect(fixes({ profile: null, connect: false, localNetwork: "denied" })).toEqual([
    ["signedOut", "signIn", "both"],
    ["localNetwork", "networkSettings", "slow"],
  ]);
  // A link still coming up, with no reason given, isn't a problem yet.
  expect(fixes({ linked: false })).toEqual([]);
});

test("Connect off promises the same network only while Network access is on", () => {
  const body = (remote: boolean) => hereTroubles({ ...well, connect: false, remote })[0];
  expect(body(true)!.body).toContain("Ones already signed in still can on the same network.");
  expect(body(true)!.closed).toBeUndefined();
  // Off, plxd listens on no network, so nothing reaches this computer at all.
  expect(body(false)!.body).toBe(
    "Your other computers and your phone can't reach macbook until it's on.",
  );
  expect(body(false)!.closed).toBe(true);
});

test("the sign-in line says Allow twice only for a new sign-in", () => {
  const [signedOut] = hereTroubles({ ...well, profile: null });
  expect(signedOut!.body).toContain("Allow twice");
  const [finish] = hereTroubles({ ...well, profile: { ...profile, unfinished: true } });
  expect(finish!.body).toContain("choose Allow.");
  expect(finish!.body).not.toContain("twice");
});

test("a route is one of three plain names", () => {
  expect(routeWords("192.168.1.20:7821")).toBe("Same network");
  expect(routeWords("203.0.113.9:7821")).toBe("Direct");
  expect(routeWords("relay:abc")).toBe("Through Parallax Connect");
  // Its messages left the relay for a faster way (0118).
  expect(routeWords("relay:abc", "udp")).toBe("Fast route through Parallax Connect");
  expect(routeWords("relay:abc", "direct")).toBe("Direct");
  expect(routeWords(undefined)).toBeUndefined();
});
