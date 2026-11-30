import { createHash } from "node:crypto";

import { expect, test } from "vite-plus/test";

import {
  accept,
  approvalCode,
  base64url,
  commitment,
  fromBase64url,
  newDpopKey,
  pkceChallenge,
  proof,
  thumbprint,
} from "./crypto";

const sha256 = (...parts: (string | Uint8Array)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

test("the code and commitment are 0091's, as the phone and plxd compute them", async () => {
  const host = new Uint8Array(32).fill(7);
  const client = new Uint8Array(32).fill(9);
  const hash = sha256("parallax-approval-code\0", host, client, "host", "\0", "thumb");
  const expected = String(hash.readBigUInt64BE(0) % 1_000_000n).padStart(6, "0");
  expect(await approvalCode(host, client, "host", "thumb")).toBe(expected);
  expect(await commitment(host)).toBe(base64url(sha256("parallax-approval-commit\0", host)));
});

test("the DPoP key can't be read out, and its thumbprint is RFC 7638's", async () => {
  const key = await newDpopKey();
  expect(key.privateKey.extractable).toBe(false);
  await expect(crypto.subtle.exportKey("jwk", key.privateKey)).rejects.toThrow();
  const { x, y } = await crypto.subtle.exportKey("jwk", key.publicKey);
  expect(await thumbprint(key)).toBe(
    base64url(sha256(`{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`)),
  );
});

test("a proof names its request and token, and verifies with the key in its header", async () => {
  const key = await newDpopKey();
  const signed = await proof(key, "POST", "https://h.relay/api/auth/account", "token");
  const [header, claims, signature] = signed.split(".");
  const json = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64url(part)));
  expect(json(header!)).toMatchObject({
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: { kty: "EC", crv: "P-256" },
  });
  expect(json(header!).jwk.d).toBeUndefined();
  expect(json(claims!)).toMatchObject({
    htm: "POST",
    htu: "https://h.relay/api/auth/account",
    ath: base64url(sha256("token")),
  });
  const inHeader = await crypto.subtle.importKey(
    "jwk",
    json(header!).jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    inHeader,
    fromBase64url(signature!),
    new TextEncoder().encode(`${header}.${claims}`),
  );
  expect(valid).toBe(true);
});

test("PKCE's S256 and the WebSocket accept match their RFCs' examples", async () => {
  expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
  expect(await accept("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});
