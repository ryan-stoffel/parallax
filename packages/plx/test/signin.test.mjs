// @ts-check
// Sign-in against a fake Clerk: the loopback flow with PKCE, and the device grant.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { authorizeUrl, canOpenBrowser, proofNonce, proveComputer, signIn } from "../src/signin.mjs";

test("authorizeUrl asks for plx's scope unless told another", () => {
  const clerk = { api: "https://clerk.test", clientId: "client" };
  const request = { redirectUri: "http://127.0.0.1/callback", state: "state", verifier: "verifier" };
  const scope = (/** @type {string} */ url) => new URL(url).searchParams.get("scope");
  assert.equal(scope(authorizeUrl(clerk, request)), "profile email");
  assert.equal(scope(authorizeUrl(clerk, { ...request, scope: "profile offline_access" })), "profile offline_access");
});

/**
 * A fake Clerk whose token endpoint accepts `good-code` with the verifier matching the challenge
 * the test saw, and records each grant.
 */
async function fakeClerk() {
  /** @type {URLSearchParams[]} */
  const grants = [];
  /** @type {string | undefined} */
  let challenge;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const grant = new URLSearchParams(body);
      grants.push(grant);
      const verified = createHash("sha256").update(grant.get("code_verifier") ?? "").digest("base64url") === challenge;
      const ok = req.url === "/oauth/token" && grant.get("code") === "good-code" && verified && grant.get("client_id") === "client";
      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? { access_token: "token-1", expires_in: 3600 } : { error: "invalid_grant", error_description: "The code is invalid" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    clerk: { api: `http://127.0.0.1:${port}`, clientId: "client" },
    grants,
    /** Reads the challenge from an authorize URL, as Clerk would keep it. @param {string} url */
    authorize(url) {
      const params = new URL(url).searchParams;
      challenge = params.get("code_challenge") ?? undefined;
      return params;
    },
    close: () => server.close(),
  };
}

/**
 * Runs `body` with console.log captured, passing it what was printed so far.
 * @param {(printed: () => string) => Promise<string>} body
 */
async function quietly(body) {
  const lines = /** @type {string[]} */ ([]);
  const log = console.log;
  console.log = (/** @type {unknown[]} */ ...args) => void lines.push(args.join(" "));
  try {
    return { token: await body(() => lines.join("\n")), out: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

test("a browser opens only without --no-browser, outside SSH, and on Linux with a display", () => {
  assert.equal(canOpenBrowser({}, "darwin", false), true);
  assert.equal(canOpenBrowser({}, "win32", false), true);
  assert.equal(canOpenBrowser({}, "darwin", true), false);
  assert.equal(canOpenBrowser({ SSH_CONNECTION: "10.0.0.2 51000 10.0.0.3 22" }, "darwin", false), false);
  assert.equal(canOpenBrowser({}, "linux", false), false);
  assert.equal(canOpenBrowser({ WAYLAND_DISPLAY: "wayland-0" }, "linux", false), true);
  assert.equal(canOpenBrowser({ DISPLAY: ":0", SSH_CONNECTION: "x" }, "linux", false), false);
});

test("the loopback flow takes only the callback with its state, and redeems its code here", async () => {
  const clerk = await fakeClerk();
  const { token, out } = await quietly(() =>
    signIn({
      command: "connect",
      clerk: clerk.clerk,
      browser: true,
      // The test is the browser: a guess without the state is refused, then Clerk's redirect lands.
      open: async (url) => {
        const params = clerk.authorize(url);
        const redirect = new URL(params.get("redirect_uri") ?? "");
        assert.equal(redirect.hostname, "127.0.0.1");
        const guessed = await fetch(`${redirect.href}?code=good-code&state=guess`);
        assert.equal(guessed.status, 403);
        void fetch(`${redirect.href}?code=good-code&state=${params.get("state")}`).then(async (res) => {
          assert.match(await res.text(), /You're signed in/);
        });
        return true;
      },
    }),
  );
  assert.equal(token, "token-1");
  assert.match(out, /Opened your browser to sign in/);
  assert.equal(clerk.grants.length, 1);
  assert.match(clerk.grants[0]?.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  clerk.close();
});

test("a computer's proof has the nonce plxd checks, and its refresh token is revoked before it's used", async () => {
  // plxd, the desktop, and the phone have the same vector.
  const computer = "kZ3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
  assert.equal(proofNonce(computer), "c8tGANvDw1FAVQTG6oPtj4KKdhx6VOLcSsrlvUMuzBk");
  for (const failures of [0, 2, 99]) {
    /** @type {string[]} */
    const asked = [];
    const server = createServer((req, res) => {
      asked.push(req.url ?? "");
      const down = req.url === "/oauth/token/revoke" && asked.length - 1 <= failures;
      res.writeHead(down ? 503 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "access", refresh_token: "spare", id_token: "id" }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    let sleeps = 0;
    const proving = proveComputer(
      {
        timeoutMs: 5000,
        clerk: { api: `http://127.0.0.1:${port}`, clientId: "client", deviceClientId: "device" },
        sleep: async () => assert.ok(++sleeps < 10, "it never stops trying"),
        open: async (url) => {
          const params = new URL(url).searchParams;
          assert.deepEqual(["client_id", "scope", "nonce"].map((name) => params.get(name)), ["device", "openid", proofNonce(computer)]);
          void fetch(`${params.get("redirect_uri")}?code=c&state=${params.get("state")}`);
          return true;
        },
      },
      computer,
    );
    if (failures > 5) await assert.rejects(quietly(async () => (await proving).idToken), /Run plx connect again in a minute/);
    else assert.deepEqual((await quietly(async () => JSON.stringify(await proving))).token, JSON.stringify({ idToken: "id", computer }));
    assert.deepEqual(asked, ["/oauth/token", ...Array(Math.min(failures + 1, 5)).fill("/oauth/token/revoke")]);
    server.close();
  }
});

test("the loopback flow reports Clerk's error", async () => {
  const clerk = await fakeClerk();
  await assert.rejects(
    quietly(() =>
      signIn({
        command: "connect",
        clerk: clerk.clerk,
        browser: true,
        open: async (url) => {
          const params = new URL(url).searchParams;
          void fetch(`${params.get("redirect_uri")}?error=access_denied&error_description=The+user+denied+access&state=${params.get("state")}`);
          return false;
        },
      }),
    ),
    /The user denied access/,
  );
  clerk.close();
});

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const CLERK_REFUSAL = "The requested OAuth 2.0 Client does not have the 'urn:ietf:params:oauth:grant-type:device_code' grant.";

/**
 * A fake Clerk with the device grant, per RFC 8628. Time is the fake's `sleep`, so a poll sooner
 * than the current interval counts as `early` and gets `slow_down`, as a real server answers it.
 * Each other poll takes the next of `polls`: an OAuth error, `token`, `drop` (the connection
 * breaks), or `503`. `metadata` and `device` replace what discovery and the device endpoint answer,
 * and a string `metadata` is sent as it is.
 * @param {{ polls?: string[], metadata?: unknown, discoveryStatus?: number, device?: Record<string, unknown>, deviceStatus?: number }} [options]
 */
async function fakeDeviceClerk({ polls = [], metadata, discoveryStatus = 200, device, deviceStatus = 200 } = {}) {
  /** @type {URLSearchParams[]} */
  const deviceRequests = [];
  /** @type {URLSearchParams[]} */
  const tokenRequests = [];
  /** @type {number[]} */
  const waits = [];
  const answer = device ?? {
    device_code: "secret-device-code",
    user_code: "WDJB-MJHT",
    verification_uri: "https://clerk.example/oauth/device",
    verification_uri_complete: "https://clerk.example/oauth/device?user_code=WDJB-MJHT",
    expires_in: 600,
    interval: 2,
  };
  let required = (typeof answer["interval"] === "number" ? answer["interval"] : 5) * 1000;
  let clock = 0;
  let lastPoll = 0;
  let early = 0;
  const server = createServer((req, res) => {
    /** @param {number} status @param {unknown} body */
    const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const params = new URLSearchParams(text);
      if (req.url === "/.well-known/oauth-authorization-server") {
        if (typeof metadata === "string") return void res.writeHead(discoveryStatus).end(metadata);
        return json(discoveryStatus, metadata ?? { device_authorization_endpoint: `${api}/oauth/device_authorization`, token_endpoint: `${api}/oauth/token`, grant_types_supported: ["authorization_code", DEVICE_GRANT] });
      }
      if (req.url === "/oauth/device_authorization") {
        deviceRequests.push(params);
        return json(deviceStatus, answer);
      }
      tokenRequests.push(params);
      if (clock - lastPoll < required) {
        early++;
        lastPoll = clock;
        required += 5000;
        return json(400, { error: "slow_down" });
      }
      lastPoll = clock;
      const next = polls.shift() ?? "authorization_pending";
      if (next === "drop") return void req.socket.destroy();
      if (next === "503") return void res.writeHead(503).end("Service Unavailable");
      if (next === "token") return json(200, { access_token: "secret-token", token_type: "bearer", expires_in: 3600 });
      if (next === "slow_down") required += 5000;
      return json(400, { error: next });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const api = `http://127.0.0.1:${port}`;
  return {
    clerk: { api, clientId: "client" },
    deviceRequests,
    tokenRequests,
    waits,
    early: () => early,
    /** @param {number} ms */
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    close: () => server.close(),
  };
}

/** Signs in with no browser against `fake`. @param {Awaited<ReturnType<typeof fakeDeviceClerk>>} fake */
const signInWithout = (fake, /** @type {import("../src/signin.mjs").SignInCommand} */ command = "connect") =>
  signIn({ command, clerk: fake.clerk, browser: false, open: async () => assert.fail("no browser opens without one"), sleep: fake.sleep });

test("the device grant prints the link and the short code, polls as RFC 8628 says, and finishes by itself", async () => {
  const fake = await fakeDeviceClerk({ polls: ["authorization_pending", "slow_down", "authorization_pending", "token"] });
  const { token, out } = await quietly(() => signInWithout(fake));
  fake.close();
  assert.equal(token, "secret-token");
  assert.match(out, /https:\/\/clerk\.example\/oauth\/device\?user_code=WDJB-MJHT/);
  assert.match(out, /Code: WDJB-MJHT/);
  // The link's page asks once. Only a browser plx opens itself asks twice.
  assert.match(out, /sign in, and allow this computer if it shows this code/);
  assert.doesNotMatch(out, /twice/);
  assert.doesNotMatch(out, /secret-device-code|secret-token/);
  assert.equal(fake.deviceRequests[0]?.get("client_id"), "client");
  assert.equal(fake.deviceRequests[0]?.get("scope"), "profile email");
  // Two seconds until slow_down adds five for every later poll, and never sooner than the server allows.
  assert.deepEqual(fake.waits, [2000, 2000, 7000, 7000]);
  assert.equal(fake.early(), 0);
  assert.equal(fake.tokenRequests[0]?.get("grant_type"), DEVICE_GRANT);
  assert.equal(fake.tokenRequests[0]?.get("device_code"), "secret-device-code");
  assert.equal(fake.tokenRequests[0]?.get("client_id"), "client");
});

test("with no interval it polls every 5 seconds, and with no complete link it asks to enter the code", async () => {
  const fake = await fakeDeviceClerk({ polls: ["token"], device: { device_code: "secret-device-code", user_code: "WDJB-MJHT", verification_uri: "https://clerk.example/oauth/device", expires_in: 600 } });
  const { token, out } = await quietly(() => signInWithout(fake));
  fake.close();
  assert.equal(token, "secret-token");
  assert.match(out, /enter this code/);
  assert.deepEqual(fake.waits, [5000]);
});

test("a dropped connection or a server error doubles the interval and keeps polling", async () => {
  const fake = await fakeDeviceClerk({ polls: ["drop", "503", "token"] });
  const { token } = await quietly(() => signInWithout(fake));
  fake.close();
  assert.equal(token, "secret-token");
  assert.deepEqual(fake.waits, [2000, 4000, 8000]);
  assert.equal(fake.early(), 0);
});

for (const [error, message] of /** @type {[string, RegExp][]} */ ([
  ["access_denied", /The sign-in was denied/],
  ["expired_token", /The code expired/],
  ["invalid_grant", /Clerk didn't finish the sign-in: invalid_grant/],
])) {
  test(`${error} ends the sign-in`, async () => {
    const fake = await fakeDeviceClerk({ polls: [error] });
    await assert.rejects(quietly(() => signInWithout(fake)), message);
    fake.close();
    assert.equal(fake.tokenRequests.length, 1);
  });
}

test("polling stops when the code's own lifetime ends, even if Clerk never says so", async () => {
  const fake = await fakeDeviceClerk({ device: { device_code: "secret-device-code", user_code: "WDJB-MJHT", verification_uri: "https://clerk.example/oauth/device", expires_in: 0.02, interval: 60 } });
  await assert.rejects(
    quietly(() =>
      signIn({
        clerk: fake.clerk,
        command: "connect",
        browser: false,
        open: async () => false,
        sleep: wait,
      }),
    ),
    /The code expired/,
  );
  fake.close();
  assert.equal(fake.tokenRequests.length, 0);
});

test("a wait that wakes after the code's lifetime ends doesn't poll", async () => {
  const fake = await fakeDeviceClerk({ device: { device_code: "secret-device-code", user_code: "WDJB-MJHT", verification_uri: "https://clerk.example/oauth/device", expires_in: 0.02, interval: 0.001 } });
  await assert.rejects(
    quietly(() =>
      signIn({
        clerk: fake.clerk,
        command: "connect",
        browser: false,
        open: async () => false,
        // Asked for a millisecond, it wakes well past the 20 ms lifetime, as after a laptop's sleep.
        sleep: () => wait(60),
      }),
    ),
    /The code expired/,
  );
  fake.close();
  assert.equal(fake.tokenRequests.length, 0);
});

for (const [name, options] of /** @type {[string, Parameters<typeof fakeDeviceClerk>[0]][]} */ ([
  // What Clerk's development instance answers today: the instance offers the grant, this client doesn't have it.
  ["the device endpoint refuses this OAuth application", { deviceStatus: 400, device: { error: "invalid_grant", error_description: CLERK_REFUSAL } }],
  ["the device endpoint answers RFC 6749's unauthorized_client", { deviceStatus: 400, device: { error: "unauthorized_client" } }],
  ["discovery doesn't list the device endpoint", { metadata: { token_endpoint: "https://clerk.example/oauth/token", grant_types_supported: [DEVICE_GRANT] } }],
  ["discovery doesn't list the grant", { metadata: { device_authorization_endpoint: "https://clerk.example/oauth/device_authorization", token_endpoint: "https://clerk.example/oauth/token", grant_types_supported: ["authorization_code"] } }],
])) {
  test(`the sign-in stops, saying Clerk refused the device grant, when ${name}`, async () => {
    const fake = await fakeDeviceClerk(options);
    let out = "";
    await assert.rejects(
      quietly(async (printed) => {
        try {
          return await signInWithout(fake);
        } finally {
          out = printed();
        }
      }),
      /^Error: Clerk refused the device grant, which plx signs in with when it can't open a browser here(: .+)?\. Run it where a browser can open/,
    );
    fake.close();
    // No sign-in link is printed, since nothing would take its code.
    assert.equal(out, "");
    assert.equal(fake.tokenRequests.length, 0);
  });
}

test("a refused device grant's advice fits the command", async () => {
  /** @type {[import("../src/signin.mjs").SignInCommand, RegExp][]} */
  const advice = [
    ["connect", /\. Run it where a browser can open, without --no-browser, or run `plx connect add <this computer>` from a computer that can open one, or open an issue/],
    ["add", /\. Run it again from a computer that can open a browser, without --no-browser, or open an issue/],
    ["remove", /\. Run it again in this computer's own desktop session, not over SSH and without --no-browser, so a browser can open, or open an issue/],
  ];
  for (const [command, message] of advice) {
    const fake = await fakeDeviceClerk({ deviceStatus: 400, device: { error: "unauthorized_client" } });
    await assert.rejects(quietly(() => signInWithout(fake, command)), message);
    fake.close();
  }
  // Only connect points at add.
  const fake = await fakeDeviceClerk({ deviceStatus: 400, device: { error: "unauthorized_client" } });
  await assert.rejects(quietly(() => signInWithout(fake, "remove")), (error) => error instanceof Error && !error.message.includes("plx connect add"));
  fake.close();
});

test("a refused device grant names Clerk's own reason", async () => {
  const fake = await fakeDeviceClerk({ deviceStatus: 400, device: { error: "invalid_grant", error_description: CLERK_REFUSAL } });
  await assert.rejects(quietly(() => signInWithout(fake)), (error) => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(`: ${CLERK_REFUSAL.replace(/\.$/, "")}. Run`), error.message);
    return true;
  });
  fake.close();
});

for (const [name, options, message] of /** @type {[string, Parameters<typeof fakeDeviceClerk>[0], RegExp][]} */ ([
  ["refuses the scope", { deviceStatus: 400, device: { error: "invalid_scope", error_description: "The requested scope is invalid" } }, /Clerk didn't start the sign-in: The requested scope is invalid\./],
  ["answers invalid_grant with a server error", { deviceStatus: 500, device: { error: "invalid_grant" } }, /Clerk didn't start the sign-in: invalid_grant\./],
  ["answers without a code", { device: { verification_uri: "https://clerk.example/oauth/device", expires_in: 600 } }, /Clerk didn't start the sign-in: it answered 200\./],
  ["fails its discovery document", { discoveryStatus: 503 }, /its discovery document answered 503/],
  ["sends a discovery document that isn't JSON", { metadata: "<html>Sign in to this network</html>" }, /its discovery document is malformed/],
  ["sends a discovery document that's a list", { metadata: "[]" }, /its discovery document is malformed/],
  ["sends a discovery document with no token endpoint", { metadata: { grant_types_supported: [DEVICE_GRANT] } }, /its discovery document is malformed/],
  ["sends a device endpoint that isn't a string", { metadata: { device_authorization_endpoint: 5, token_endpoint: "https://clerk.example/oauth/token", grant_types_supported: [DEVICE_GRANT] } }, /its discovery document is malformed/],
  ["sends grant types that aren't a list", { metadata: { device_authorization_endpoint: "https://clerk.example/d", token_endpoint: "https://clerk.example/oauth/token", grant_types_supported: DEVICE_GRANT } }, /its discovery document is malformed/],
])) {
  test(`the sign-in stops with the reason when Clerk ${name}`, async () => {
    const fake = await fakeDeviceClerk(options);
    await assert.rejects(quietly(() => signInWithout(fake)), message);
    fake.close();
  });
}

test("the sign-in stops with the reason when Clerk can't be reached", async () => {
  const fake = await fakeDeviceClerk();
  fake.close();
  await assert.rejects(quietly(() => signInWithout(fake)), /Couldn't reach Clerk/);
});
