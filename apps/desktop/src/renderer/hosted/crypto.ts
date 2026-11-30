// The hosted client's crypto, all WebCrypto (0108): its DPoP proofs and key thumbprint, 0091's
// commit-reveal code, and the PKCE challenge. The DPoP key's private half never leaves WebCrypto.

const encoder = new TextEncoder();

export const base64url = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export const fromBase64url = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)),
  );

export const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

const sha256 = async (...parts: (Uint8Array | string)[]) => {
  const bytes = parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part));
  const joined = new Uint8Array(bytes.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of bytes) {
    joined.set(part, at);
    at += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
};

/** A new DPoP key: ECDSA P-256 whose private half can't be read out of the browser (0108). */
export const newDpopKey = () =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);

const publicJwk = async (key: CryptoKeyPair) => {
  const { crv, kty, x, y } = await crypto.subtle.exportKey("jwk", key.publicKey);
  return { crv: crv!, kty: kty!, x: x!, y: y! };
};

/** The key's JWK thumbprint (RFC 7638), which hosts approve and the code binds. */
export async function thumbprint(key: CryptoKeyPair): Promise<string> {
  const { crv, kty, x, y } = await publicJwk(key);
  return base64url(await sha256(JSON.stringify({ crv, kty, x, y })));
}

const jwtPart = (value: object) => base64url(encoder.encode(JSON.stringify(value)));

/**
 * An ES256 `DPoP` proof (RFC 9449) for a `method` request to `url`, bound to `token` when given, as
 * plxd's `verify_proof` checks it.
 */
export async function proof(key: CryptoKeyPair, method: string, url: string, token?: string) {
  const { crv, kty, x, y } = await publicJwk(key);
  const ath = token === undefined ? undefined : base64url(await sha256(token));
  const header = jwtPart({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } });
  const claims = jwtPart({
    htm: method,
    htu: url,
    jti: crypto.randomUUID(),
    iat: Math.floor(Date.now() / 1000),
    ...(ath && { ath }),
  });
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    encoder.encode(`${header}.${claims}`),
  );
  return `${header}.${claims}.${base64url(signature)}`;
}

/** What a host's first answer to a request commits it to: its value's hash (0091). */
export const commitment = async (hostValue: Uint8Array) =>
  base64url(await sha256("parallax-approval-commit\0", hostValue));

/**
 * The 6 digits both ends of a request show (0091): a hash of both values, the host id, and this
 * browser's key thumbprint, its first 8 bytes read big-endian, modulo a million.
 */
export async function approvalCode(
  hostValue: Uint8Array,
  clientValue: Uint8Array,
  hostId: string,
  keyThumbprint: string,
): Promise<string> {
  const hash = await sha256(
    "parallax-approval-code\0",
    hostValue,
    clientValue,
    hostId,
    "\0",
    keyThumbprint,
  );
  const first = new DataView(hash.buffer).getBigUint64(0);
  return String(first % 1_000_000n).padStart(6, "0");
}

/** PKCE's S256 challenge for `verifier` (RFC 7636). */
export const pkceChallenge = async (verifier: string) => base64url(await sha256(verifier));

/** The `Sec-WebSocket-Accept` a 101 must carry for the upgrade's `nonce` (RFC 6455 §4.2.2). */
export async function accept(nonce: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-1",
    encoder.encode(`${nonce}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`),
  );
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}
