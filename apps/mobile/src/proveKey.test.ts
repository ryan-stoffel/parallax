import { afterEach, expect, test, vi } from "vitest";

import { ClerkError } from "./clerkSession";
import { proofNonce, proveKey, type Clerk } from "./proveKey";

const API = "https://clerk.parallax.codes";
const DEVICE = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";
const COMPUTER = "kZ3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";

const part = (value: object) => btoa(JSON.stringify(value)).replaceAll("=", "");

/** Clerk, whose ID token has `claims`, and what it was asked, in order. */
function clerk(claims: (nonce: string) => object, revoke: () => void = () => {}) {
  const asked: string[] = [];
  const it: Clerk = {
    api: API,
    async open(url) {
      const query = new URL(url).searchParams;
      asked.push(`${query.get("client_id")} ${query.get("scope")} ${query.get("nonce")}`);
      return `parallax://oauth/callback?code=c&state=${encodeURIComponent(query.get("state")!)}`;
    },
    async post(path, form) {
      asked.push(`${path} ${form["token"] ?? form["code"]}`);
      if (path === "token/revoke") return (revoke(), {});
      const nonce = asked[0]!.split(" ")[2]!;
      return { access_token: "access", refresh_token: "spare", id_token: `${part({ kid: "k" })}.${part(claims(nonce))}.sig` };
    },
  };
  return { it, asked };
}

afterEach(() => vi.useRealTimers());

test("the nonce is the one plxd and the desktop make", () => {
  expect(proofNonce({ device: DEVICE, computer: COMPUTER })).toBe("ZtP8US5LgvCw5SoTSNLbGiURpn2Cj5wbPF6c4vrfEYw");
  expect(proofNonce({ device: DEVICE })).toBe("kDuZ5N1-YZZr0xLW21MSyhMU2UT3xzjMgup9rEnFZ8Y");
});

test("Clerk names this phone's key, and the refresh token it adds is revoked", async () => {
  const { it, asked } = clerk((nonce) => ({ nonce, sub: "user" }));
  const proof = await proveKey(it, DEVICE, "user");
  expect(proof).toEqual({ device: DEVICE, idToken: expect.stringContaining(".sig") });
  expect(asked).toEqual([`pSYBuQAECNZfqmyp openid ${proofNonce({ device: DEVICE })}`, "token c", "token/revoke spare"]);
});

test("an ID token for another key or another account isn't kept", async () => {
  await expect(proveKey(clerk(() => ({ nonce: "other", sub: "user" })).it, DEVICE, "user")).rejects.toThrow("name this device");
  await expect(proveKey(clerk((nonce) => ({ nonce, sub: "else" })).it, DEVICE, "user")).rejects.toThrow("another account");
  await expect(proveKey(clerk((nonce) => ({ nonce })).it, DEVICE, undefined)).rejects.toThrow("another account");
});

test("nothing is kept while the refresh token isn't revoked, which it goes on trying", async () => {
  vi.useFakeTimers();
  let down = true;
  const { it, asked } = clerk(
    (nonce) => ({ nonce, sub: "user" }),
    () => {
      if (down) throw new ClerkError("down");
    },
  );
  await expect(proveKey(it, DEVICE, "user")).rejects.toThrow("Try again in a minute");
  down = false;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked.filter((each) => each === "token/revoke spare")).toHaveLength(2);
});
