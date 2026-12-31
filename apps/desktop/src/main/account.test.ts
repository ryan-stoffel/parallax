import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, test, vi } from "vite-plus/test";

import type { Profile } from "../preload/bridge";

// Electron as main sees it: a userData folder, IPC handlers by channel, a keychain that just marks
// what it encrypts, and a browser that records what it was sent to.
const electron = vi.hoisted(() => {
  process.env["PLX_CLERK_PUBLISHABLE_KEY"] = `pk_test_${btoa("clerk.parallax.test$")}`;
  process.env["PLX_CLERK_CLIENT_ID"] = "desktop";
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const focus: (() => void)[] = [];
  return {
    userData: "",
    handlers,
    focus,
    opened: [] as string[],
    app: {
      getPath: () => electron.userData,
      on: (_event: string, listener: () => void) => focus.push(listener),
      focus: () => {},
    },
    ipcMain: {
      handle: (channel: string, h: (...args: unknown[]) => unknown) => handlers.set(channel, h),
    },
    backend: "gnome_libsecret",
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => electron.backend,
      encryptString: (text: string) => Buffer.from(`enc:${Buffer.from(text).toString("base64")}`),
      decryptString: (data: Buffer) =>
        Buffer.from(data.toString().replace(/^enc:/, ""), "base64").toString(),
    },
    shell: { openExternal: async (url: string) => void electron.opened.push(url) },
    BrowserWindow: { getAllWindows: () => [] },
  };
});
vi.mock("electron", () => electron);
const published: (Profile | null)[] = [];
vi.mock("./windows", () => ({
  broadcast: (_channel: string, profile: Profile | null) => published.push(profile),
}));

const { accountPortal, frontendApi, issuedBy, passwordStore, proofNonce, startAccount } =
  await import("./account");

// A mocked Clerk instance at https://clerk.parallax.test: the OAuth endpoints the app calls, as
// Clerk documents them, with a public client that must use PKCE (S256).
const clerk = {
  codes: new Map<string, { challenge: string; redirectUri: string; nonce?: string }>(),
  access: new Set<string>(),
  refresh: new Set<string>(),
  revoked: [] as string[],
  user: {
    sub: "user_1",
    email: "ryan@example.com",
    given_name: "Ryan",
    family_name: "Stoffel",
    picture: "https://img.clerk.test/ryan.png",
  },
  issued: 0,
  pictureDown: false,
  /** How the token endpoint fails, if it does: a refused connection or a 503. */
  tokenDown: undefined as "refused" | "503" | undefined,
  /** The key it signs ID tokens with, and what the application for proofs (0116) does wrong. */
  signingKey: "key1",
  devices: {} as { revokeDown?: boolean; sub?: string; nonce?: string; held?: Promise<void> },
};
/** What the application for proofs gives for `grant`: Clerk adds a refresh token nobody asked for. */
function issueProof(grant: { nonce?: string }) {
  const part = (json: object) => Buffer.from(JSON.stringify(json)).toString("base64url");
  const claims = { sub: clerk.user.sub, nonce: grant.nonce, ...clerk.devices };
  const refresh_token = `spare${++clerk.issued}`;
  clerk.refresh.add(refresh_token);
  return Response.json({
    access_token: `unused${clerk.issued}`,
    refresh_token,
    expires_in: 86400,
    id_token: `${part({ alg: "RS256", kid: clerk.signingKey })}.${part(claims)}.sig`,
  });
}
function issue(refreshToken = `rt${++clerk.issued}`) {
  const accessToken = `at${clerk.issued}`;
  clerk.access.add(accessToken);
  clerk.refresh.add(refreshToken);
  return Response.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: 86400,
  });
}
const oauthError = (error: string) => Response.json({ error }, { status: 400 });

// Clerk's development instance, as the app's development session reaches it (PLX-1465): refresh
// and revoke, for the app's application there only.
const development = { refresh: new Set<string>(), revoked: [] as string[], issued: 0 };
function developmentClerk(url: URL, init?: RequestInit) {
  const form = new URLSearchParams(init?.body as URLSearchParams | undefined);
  if (form.get("client_id") !== "SXDueyOLOJ2v4Vmq") return oauthError("invalid_client");
  if (url.pathname === "/oauth/token/revoke") {
    development.revoked.push(form.get("token")!);
    return new Response(null, { status: 200 });
  }
  if (!development.refresh.delete(form.get("refresh_token")!)) return oauthError("invalid_grant");
  const n = ++development.issued;
  development.refresh.add(`dev_rt${n}`);
  return Response.json({
    access_token: `dev_at${n}`,
    refresh_token: `dev_rt${n}`,
    expires_in: 86400,
  });
}

const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
  const url = new URL(input);
  if (url.host === "adjusted-mastodon-8705.clerk.accounts.dev") return developmentClerk(url, init);
  if (url.host === "img.clerk.test" && clerk.pictureDown) throw new TypeError("fetch failed");
  if (url.host === "img.clerk.test")
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
  if (url.host !== "clerk.parallax.test") return realFetch(input, init);
  if (url.pathname === "/oauth/token" && clerk.tokenDown === "refused")
    throw new TypeError("fetch failed");
  if (url.pathname === "/oauth/token" && clerk.tokenDown === "503")
    return new Response(null, { status: 503 });
  const form = new URLSearchParams(init?.body as URLSearchParams | undefined);
  const forProofs = form.get("client_id") === "devices";
  if (form.get("client_id") !== null && form.get("client_id") !== "desktop" && !forProofs)
    return oauthError("invalid_client");
  switch (url.pathname) {
    case "/oauth/token": {
      if (form.get("grant_type") === "authorization_code") {
        const grant = clerk.codes.get(form.get("code")!);
        clerk.codes.delete(form.get("code")!);
        const verifier = createHash("sha256").update(form.get("code_verifier") ?? "");
        if (
          !grant ||
          grant.redirectUri !== form.get("redirect_uri") ||
          grant.challenge !== verifier.digest("base64url")
        )
          return oauthError("invalid_grant");
        if (forProofs) await clerk.devices.held;
        return forProofs ? issueProof(grant) : issue();
      }
      const old = form.get("refresh_token")!;
      if (!clerk.refresh.delete(old)) return oauthError("invalid_grant");
      // As Clerk does: its userinfo refuses the tokens from before a refresh.
      clerk.access.clear();
      return issue();
    }
    case "/oauth/userinfo": {
      const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
      if (!clerk.access.has(bearer!)) return new Response(null, { status: 401 });
      return Response.json({ object: "oauth_user_info", ...clerk.user });
    }
    case "/.well-known/jwks.json":
      return Response.json({ keys: [{ kid: clerk.signingKey }] });
    case "/oauth/token/revoke":
      if (forProofs && clerk.devices.revokeDown) return new Response(null, { status: 503 });
      clerk.revoked.push(form.get("token")!);
      clerk.refresh.delete(form.get("token")!);
      return new Response(null, { status: 200 });
  }
  return new Response(null, { status: 404 });
});

/** Plays the browser on Clerk's page: the user signs in, and Clerk sends back a code. */
async function signInInBrowser(sent: string, state = new URL(sent).searchParams.get("state")) {
  const authorize = new URL(sent);
  const redirectUri = authorize.searchParams.get("redirect_uri")!;
  const code = `code${clerk.codes.size + 1}`;
  const nonce = authorize.searchParams.get("nonce") ?? undefined;
  const challenge = authorize.searchParams.get("code_challenge")!;
  clerk.codes.set(code, { challenge, redirectUri, ...(nonce && { nonce }) });
  return realFetch(`${redirectUri}?code=${code}&state=${state}`, { redirect: "manual" });
}

const call = (channel: string, ...args: unknown[]) =>
  electron.handlers.get(channel)!({}, ...args) as Promise<string | undefined>;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const savedFile = () => path.join(electron.userData, "account");

const dirs: string[] = [];
beforeEach(() => {
  electron.userData = fs.mkdtempSync(path.join(os.tmpdir(), "plx-account-"));
  dirs.push(electron.userData);
  electron.opened.length = 0;
  published.length = 0;
});
afterAll(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test("a publishable key names its Frontend API and Account Portal", () => {
  const live = frontendApi(`pk_live_${btoa("clerk.parallax.codes$")}`);
  expect(live).toBe("https://clerk.parallax.codes");
  expect(accountPortal(live)).toBe("https://accounts.parallax.codes");
  const dev = frontendApi("pk_test_YWRqdXN0ZWQtbWFzdG9kb24tODcwNS5jbGVyay5hY2NvdW50cy5kZXYk");
  expect(dev).toBe("https://adjusted-mastodon-8705.clerk.accounts.dev");
  expect(accountPortal(dev)).toBe("https://adjusted-mastodon-8705.accounts.dev");
});

test("signs in with PKCE through the browser; main keeps the tokens, encrypted", async () => {
  startAccount();
  expect(await call("parallax:profile")).toBeNull();
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  const sent = new URL(electron.opened[0]!);
  expect(sent.origin + sent.pathname).toBe("https://clerk.parallax.test/oauth/authorize");
  expect(Object.fromEntries(sent.searchParams)).toMatchObject({
    response_type: "code",
    client_id: "desktop",
    scope: "profile email offline_access",
    code_challenge_method: "S256",
  });
  expect(sent.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

  // A callback without the sign-in's state, as from another program, doesn't count.
  expect((await signInInBrowser(sent.href, "guess")).status).toBe(403);
  const page = await signInInBrowser(sent.href);
  expect(await page.text()).toContain("Signed in to Parallax");
  await expect(answer).resolves.toBeUndefined();

  await vi.waitFor(() => expect(published.at(-1)?.picture).toBe("data:image/png;base64,AQID"));
  expect(published.at(-1)).toEqual({
    firstName: "Ryan",
    lastName: "Stoffel",
    name: "Ryan Stoffel",
    email: "ryan@example.com",
    picture: "data:image/png;base64,AQID",
  });
  // The renderer never gets a token, and the disk only gets it encrypted.
  expect(JSON.stringify(published)).not.toMatch(/\b(at|rt)\d/);
  const disk = fs.readFileSync(savedFile()).toString();
  expect(disk).toMatch(/^enc:/);
  expect(electron.safeStorage.decryptString(Buffer.from(disk))).toContain('"refreshToken":"rt1"');
});

test("a code traded without the sign-in's verifier, or a denied sign-in, tells only the app why", async () => {
  startAccount();
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  const sent = new URL(electron.opened[0]!);
  sent.searchParams.set("code_challenge", "someone-elses");
  const page = await signInInBrowser(sent.href);
  expect(await page.text()).not.toContain("invalid_grant");
  await expect(answer).resolves.toBe("invalid_grant");

  const denied = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(2));
  const again = new URL(electron.opened[1]!);
  const back = `${again.searchParams.get("redirect_uri")}?error=access_denied&error_description=<b>No</b>&state=${again.searchParams.get("state")}`;
  expect(await (await realFetch(back)).text()).not.toContain("&lt;b&gt;No");
  await expect(denied).resolves.toBe("<b>No</b>");
  expect(published.filter(Boolean)).toEqual([]);
});

test("a restart shows the saved profile at once, then refreshes it; sign-out revokes", async () => {
  startAccount();
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  await signInInBrowser(electron.opened[0]!);
  await answer;
  const before = electron.safeStorage.decryptString(fs.readFileSync(savedFile()));
  const refreshToken = JSON.parse(before).refreshToken as string;

  // The next launch, after the name changed on Clerk's page.
  clerk.user = { ...clerk.user, given_name: "Ry", picture: "" };
  published.length = 0;
  startAccount();
  expect(await call("parallax:profile")).toMatchObject({ name: "Ryan Stoffel" });
  await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ name: "Ry Stoffel" }));
  // Clerk rotated the refresh token, and the app kept the new one.
  const after = JSON.parse(electron.safeStorage.decryptString(fs.readFileSync(savedFile())));
  expect(after.refreshToken).not.toBe(refreshToken);
  expect(clerk.refresh.has(after.refreshToken)).toBe(true);

  await call("parallax:signOut");
  expect(published.at(-1)).toBeNull();
  expect(clerk.revoked).toEqual([after.refreshToken]);
  expect(fs.existsSync(savedFile())).toBe(false);
  await settle();
});

test("Clerk not answering isn't signed out; it says so until a refresh works", async () => {
  const signIn = startAccount();
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  await signInInBrowser(electron.opened[0]!);
  await answer;

  const failing = startAccount();
  await vi.waitFor(() => expect(failing.clerkUnreachable()).toBe(false));
  clerk.tokenDown = "refused";
  expect(await failing.freshToken()).toBeUndefined();
  expect(failing.clerkUnreachable()).toBe(true);
  clerk.tokenDown = "503";
  expect(await failing.freshToken()).toBeUndefined();
  expect(failing.clerkUnreachable()).toBe(true);
  expect(fs.existsSync(savedFile())).toBe(true);

  clerk.tokenDown = undefined;
  expect(await failing.freshToken()).toBeDefined();
  expect(failing.clerkUnreachable()).toBe(false);
  expect(signIn.clerkUnreachable()).toBe(false);

  // Clerk refusing the token answered, so it isn't an outage.
  clerk.refresh.clear();
  expect(await failing.freshToken()).toBeUndefined();
  expect(failing.clerkUnreachable()).toBe(false);
});

test("a refresh token revoked elsewhere signs this computer out", async () => {
  startAccount();
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  await signInInBrowser(electron.opened[0]!);
  await answer;
  clerk.refresh.clear();

  published.length = 0;
  startAccount();
  await vi.waitFor(() => expect(published.at(-1)).toBeNull());
  expect(fs.existsSync(savedFile())).toBe(false);
});

test("an unreadable or older (Supabase) session file is signed out, and removed", async () => {
  fs.writeFileSync(savedFile(), electron.safeStorage.encryptString('{"sb-x-auth-token":"{}"}'));
  startAccount();
  expect(await call("parallax:profile")).toBeNull();
  expect(fs.existsSync(savedFile())).toBe(false);
});

test("a session from another Clerk instance is signed out, and one saved before the app kept its instance is development's (PLX-1049)", async () => {
  const dev = "https://adjusted-mastodon-8705.clerk.accounts.dev";
  expect(issuedBy({})).toBe(dev);
  expect(issuedBy({ api: "https://clerk.parallax.codes" })).toBe("https://clerk.parallax.codes");
  const user = { given_name: "Ryan" };
  // This instance would take the token, so only the saved instance signs it out.
  clerk.refresh.add("rt_old");
  const saved = { refreshToken: "rt_old", user, api: "https://clerk.other.test" };
  fs.writeFileSync(savedFile(), electron.safeStorage.encryptString(JSON.stringify(saved)));
  startAccount();
  expect(await call("parallax:profile")).toBeNull();
  expect(await call("parallax:accountMoved")).toBe(true);
  expect(fs.existsSync(savedFile())).toBe(false);
  expect(clerk.refresh.has("rt_old")).toBe(true);
  // One this instance issued stays signed in.
  fs.writeFileSync(
    savedFile(),
    electron.safeStorage.encryptString(
      JSON.stringify({ refreshToken: "rt_old", user, api: "https://clerk.parallax.test" }),
    ),
  );
  startAccount();
  expect(await call("parallax:profile")).toMatchObject({ firstName: "Ryan" });
  expect(await call("parallax:accountMoved")).toBe(false);
  await settle();
});

test("a development session stays for its computers until they move to production (PLX-1465)", async () => {
  // Saved before the app kept its instance, so the development instance's.
  development.refresh.add("dev_rt0");
  const saved = { refreshToken: "dev_rt0", user: { given_name: "Dev" } };
  fs.writeFileSync(savedFile(), electron.safeStorage.encryptString(JSON.stringify(saved)));
  const first = startAccount();
  // Until production signs in, it's the account, for every computer.
  expect(await call("parallax:profile")).toMatchObject({ firstName: "Dev" });
  expect(await call("parallax:accountMoved")).toBe(false);
  expect(first.move.pending()).toEqual({ signedIn: false });
  expect(await first.accessToken()).toMatch(/^dev_at/);
  expect(await first.accessToken("host_a")).toMatch(/^dev_at/);

  // It outlives a restart, and a sign-in to production takes over all but the computers the
  // development account still lists.
  const account = startAccount();
  expect(await call("parallax:profile")).toMatchObject({ firstName: "Dev" });
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  await signInInBrowser(electron.opened[0]!);
  await answer;
  expect(published.at(-1)?.firstName).toBe(clerk.user.given_name);
  // Until the development list is read, every computer is still on it.
  expect(account.move.pending()).toEqual({ signedIn: true });
  expect(await account.accessToken("host_b")).toMatch(/^dev_at/);
  account.move.listed(["host_a"]);
  expect(account.move.pending()).toEqual({ hosts: ["host_a"], signedIn: true });
  expect(await account.accessToken()).toMatch(/^at\d/);
  expect(await account.accessToken("host_b")).toMatch(/^at\d/);
  expect(await account.accessToken("host_a")).toMatch(/^dev_at/);
  expect(await account.freshToken("host_a")).toMatch(/^dev_at/);
  expect(await account.move.developmentToken()).toMatch(/^dev_at/);

  // None left: the move is done, and the development session goes, revoked.
  account.move.listed([]);
  expect(account.move.pending()).toBeUndefined();
  expect(await account.accessToken("host_a")).toMatch(/^at\d/);
  await vi.waitFor(() => expect(development.revoked).toHaveLength(1));
  expect(fs.existsSync(path.join(electron.userData, "account-development"))).toBe(false);
});

test("Linux's basic_text backend, a hardcoded password, keeps the session in memory", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "linux" });
  electron.backend = "basic_text";
  try {
    // A file an older build saved that way is removed.
    fs.writeFileSync(savedFile(), electron.safeStorage.encryptString('{"refreshToken":"rt0"}'));
    startAccount();
    expect(fs.existsSync(savedFile())).toBe(false);

    const answer = call("parallax:signIn", false);
    await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
    await signInInBrowser(electron.opened[0]!);
    await expect(answer).resolves.toBeUndefined();
    expect(published.at(-1)).toMatchObject({ email: "ryan@example.com" });
    expect(fs.existsSync(savedFile())).toBe(false);
    await call("parallax:signOut");
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    electron.backend = "gnome_libsecret";
  }
});

test("Linux asks for the Secret Service where Chromium wouldn't find a keychain itself", async () => {
  const on = (env: NodeJS.ProcessEnv, hasSwitch = false) => passwordStore("linux", env, hasSwitch);
  expect(on({ XDG_CURRENT_DESKTOP: "Hyprland" })).toBe("gnome-libsecret");
  expect(on({})).toBe("gnome-libsecret");
  expect(on({ XDG_CURRENT_DESKTOP: "GNOME" })).toBe("gnome-libsecret");
  expect(on({ XDG_CURRENT_DESKTOP: "KDE" })).toBeUndefined();
  expect(on({ DESKTOP_SESSION: "plasma" })).toBeUndefined();
  expect(on({ KDE_FULL_SESSION: "true" })).toBeUndefined();
  expect(on({ XDG_CURRENT_DESKTOP: "Hyprland" }, true)).toBeUndefined();
  expect(passwordStore("darwin", {}, false)).toBeUndefined();
});

// The second step of a sign-in (0116): an ID token that names this device's keys.

test("a proof's nonce names both keys, as plxd, the phone, and plx connect make it", () => {
  const device = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";
  const computer = "kZ3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
  expect(proofNonce({ device, computer })).toBe("ZtP8US5LgvCw5SoTSNLbGiURpn2Cj5wbPF6c4vrfEYw");
  expect(proofNonce({ device })).toBe("kDuZ5N1-YZZr0xLW21MSyhMU2UT3xzjMgup9rEnFZ8Y");
  expect(proofNonce({ computer })).toBe("c8tGANvDw1FAVQTG6oPtj4KKdhx6VOLcSsrlvUMuzBk");
});

const keys = { device: "this-device", computer: "this-computer" };
/** The app on an instance with the application for proofs, with `keys` to prove. */
async function startWithProofs(proves: object = keys) {
  vi.stubEnv("PLX_CLERK_DEVICE_CLIENT_ID", "devices");
  const account = startAccount();
  let finishes = 0;
  account.onFinish(() => finishes++);
  await account.readKeys(async () => proves);
  return { account, finishes: () => finishes };
}
const savedSession = () =>
  JSON.parse(electron.safeStorage.decryptString(fs.readFileSync(savedFile())));
/** Signs in, and answers where the same browser tab was then sent for the second step. */
async function firstStep() {
  const answer = call("parallax:signIn", false);
  const before = electron.opened.length;
  await vi.waitFor(() => expect(electron.opened).toHaveLength(before + 1));
  const back = await signInInBrowser(electron.opened.at(-1)!);
  await expect(answer).resolves.toBeUndefined();
  return back.headers.get("location")!;
}
beforeEach(() => {
  vi.unstubAllEnvs();
  clerk.devices = {};
  clerk.signingKey = "key1";
  clerk.revoked.length = 0;
});

test("a sign-in goes on to have Clerk name this device's keys, whose spare refresh token is revoked and never kept", async () => {
  const { account, finishes } = await startWithProofs();
  const sent = new URL(await firstStep());
  expect(sent.origin + sent.pathname).toBe("https://clerk.parallax.test/oauth/authorize");
  expect(Object.fromEntries(sent.searchParams)).toMatchObject({
    client_id: "devices",
    scope: "openid",
    nonce: proofNonce(keys),
    code_challenge_method: "S256",
  });
  // The app is signed in by now, and says nothing of what's left while the browser is on it.
  expect(published.at(-1)).toMatchObject({ name: expect.any(String) as string });
  expect(published.at(-1)).not.toHaveProperty("unfinished");
  expect(account.proof()).toBeUndefined();

  expect(await (await signInInBrowser(sent.href)).text()).toContain("Signed in to Parallax");
  await vi.waitFor(() => expect(finishes()).toBe(1));
  expect(account.proof()).toEqual({ idToken: expect.any(String) as string, ...keys });
  expect(account.computerProof()).toEqual(account.proof());
  expect(published.at(-1)).not.toHaveProperty("unfinished");
  expect(clerk.revoked).toEqual([expect.stringMatching(/^spare/)]);
  expect(JSON.stringify(savedSession())).not.toMatch(/spare|unused/);

  // It lasts through restarts and new tokens, and Starting over leaves the computer's.
  const { account: next } = await startWithProofs();
  expect(await next.freshToken()).toMatch(/^at/);
  expect(next.proof()?.idToken).toBe(savedSession().proof.idToken);
  await next.readKeys(async () => ({ ...keys, device: "new-key" }));
  expect(next.proof()).toBeUndefined();
  expect(next.computerProof()).toBeDefined();
  expect(next.canFinish()).toBe(true);
  expect(published.at(-1)).not.toHaveProperty("unfinished");
});

test.each([
  ["a refresh token Clerk didn't confirm revoking", { revokeDown: true }],
  ["another account", { sub: "user_2" }],
  ["other keys", { nonce: proofNonce({ device: "someone-elses" }) }],
])("the second step keeps nothing after %s, and the sign-in stands", async (_what, wrong) => {
  const { account, finishes } = await startWithProofs();
  clerk.devices = wrong;
  const page = await signInInBrowser(await firstStep());
  expect(await page.text()).toContain("choose Finish signing in");
  await vi.waitFor(() => expect(finishes()).toBe(1));
  expect(account.proof()).toBeUndefined();
  expect(savedSession()).not.toHaveProperty("proof");
  expect(published.at(-1)).toMatchObject({ unfinished: true });
  // New computers take a code meanwhile, as nothing says a second try would go better.
  expect(account.canFinish()).toBe(false);
  expect(await account.freshToken()).toMatch(/^at/);

  // Finish signing in does that step alone, also after a computer was given a fresh token.
  clerk.devices = {};
  await account.freshToken();
  const finishing = call("parallax:finishSignIn");
  await vi.waitFor(() => expect(electron.opened).toHaveLength(2));
  await signInInBrowser(electron.opened[1]!);
  await expect(finishing).resolves.toBeUndefined();
  expect(account.proof()).toMatchObject(keys);
  expect(published.at(-1)).not.toHaveProperty("unfinished");
});

test("back in the app with the second step still open, it's offered again, and that page still counts", async () => {
  const { account } = await startWithProofs();
  const page = await firstStep();
  expect(published.at(-1)).not.toHaveProperty("unfinished");
  electron.focus.at(-1)!();
  expect(published.at(-1)).toMatchObject({ unfinished: true });
  await signInInBrowser(page);
  await vi.waitFor(() => expect(account.proof()).toBeDefined());
  expect(published.at(-1)).not.toHaveProperty("unfinished");
});

test.each(["a sign-out", "another sign-in"])(
  "a second step on its way counts for nothing after %s",
  async (what) => {
    const { account } = await startWithProofs();
    let signedOut = 0;
    account.onSignOut(() => signedOut++);
    const page = await firstStep();
    let answer = () => {};
    clerk.devices = { held: new Promise((resolve) => (answer = resolve)) };
    const opened = signInInBrowser(page).catch(() => undefined);
    await settle();
    if (what === "a sign-out") await call("parallax:signOut");
    else await firstStep();
    expect(account.signedOut()).toBe(what === "a sign-out");
    expect(signedOut > 0).toBe(what === "a sign-out");
    const before = clerk.revoked.length;
    answer();
    await opened;
    await vi.waitFor(() => expect(clerk.revoked.length).toBeGreaterThan(before));
    await settle();
    expect(account.proof()).toBeUndefined();
  },
);

test("a proof signed with a key Clerk has since replaced is dropped, so the app asks to finish again", async () => {
  await startWithProofs();
  await signInInBrowser(await firstStep());
  await vi.waitFor(() => expect(savedSession()).toHaveProperty("proof"));
  const { account } = await startWithProofs();
  await settle();
  expect(account.proof()).toBeDefined();

  clerk.signingKey = "key2";
  const { account: later } = await startWithProofs();
  await vi.waitFor(() => expect(later.proof()).toBeUndefined());
  expect(published.at(-1)).toMatchObject({ unfinished: true });
  expect(later.canFinish()).toBe(true);
});

test("an instance with no application for proofs, or a plxd with no key, signs in in one step", async () => {
  const account = startAccount();
  await account.readKeys(async () => keys);
  const answer = call("parallax:signIn", false);
  await vi.waitFor(() => expect(electron.opened).toHaveLength(1));
  expect((await signInInBrowser(electron.opened[0]!)).status).toBe(200);
  await expect(answer).resolves.toBeUndefined();
  expect(account.canFinish()).toBe(false);
  expect(published.at(-1)).not.toHaveProperty("unfinished");

  const { account: keyless } = await startWithProofs({ computer: "this-computer" });
  expect(keyless.canFinish()).toBe(false);
});
