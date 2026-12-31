import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { t } from "i18next";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Profile } from "../preload/bridge";
import {
  DEVICE_CLIENT_IDS,
  proofText,
  readIdToken,
  signedByOldKey,
  type ProofKeys,
} from "../preload/accountProof";
import type { AccountProof } from "../protocol/generated/protocol";
import { serveCallback, type Callback, type NextStep } from "./loopback";
import { broadcast } from "./windows";

// The Clerk instance that holds Parallax accounts (0067), named by its publishable key, and the
// app's OAuth application there: production's. Both are public. PLX_CLERK_PUBLISHABLE_KEY and
// PLX_CLERK_CLIENT_ID point a dev build at another instance.
const PUBLISHABLE_KEY =
  process.env["PLX_CLERK_PUBLISHABLE_KEY"] ?? "pk_live_Y2xlcmsucGFyYWxsYXguY29kZXMk";
const CLIENT_ID = process.env["PLX_CLERK_CLIENT_ID"] ?? "mp9Q72aAbB0LC83O";

/** The development instance's Frontend API, which issued every session saved before the app kept one. */
const DEVELOPMENT_API = "https://adjusted-mastodon-8705.clerk.accounts.dev";
/** The app's OAuth application on the development instance. */
const DEVELOPMENT_CLIENT_ID = "SXDueyOLOJ2v4Vmq";

/** The `nonce` that names `keys` to Clerk, which signs it into the ID token (0116). */
export const proofNonce = (keys: ProofKeys) =>
  createHash("sha256").update(proofText(keys)).digest("base64url");

/** The Frontend API that issued a saved session (PLX-1049). */
export const issuedBy = (saved: { api?: unknown }) =>
  typeof saved.api === "string" ? saved.api : DEVELOPMENT_API;
const SCOPES = "profile email offline_access";

/** The Frontend API a publishable key names: `pk_test_` or `pk_live_`, then base64 of `<host>$`. */
export function frontendApi(publishableKey: string): string {
  const encoded = publishableKey.replace(/^pk_(test|live)_/, "");
  return `https://${Buffer.from(encoded, "base64").toString().replace(/\$$/, "")}`;
}

/**
 * Clerk's hosted Account Portal for a Frontend API: `accounts.<domain>` beside `clerk.<domain>`,
 * or `<slug>.accounts.dev` for a development instance's `<slug>.clerk.accounts.dev`.
 */
export function accountPortal(api: string): string {
  return api
    .replace("://clerk.", "://accounts.")
    .replace(/\.clerk\.accounts\.dev$/, ".accounts.dev");
}

/** What Clerk's userinfo says of the user (OpenID Connect claims), as much as the app shows. */
type User = {
  sub?: string;
  email?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
};

/**
 * What the app keeps, encrypted: the refresh token, the user, to show before Clerk answers, and
 * the Frontend API that issued them. One saved before the app kept it is the development
 * instance's (PLX-1049), which is kept beside production's until its computers move (PLX-1465).
 * A session from any other instance is signed out. `proof` is what the sign-in's second step gave
 * (0116).
 */
type Session = { refreshToken: string; user: User; api: string; proof?: AccountProof };

/** A failed call to Clerk. `revoked` if Clerk refused the refresh token itself, `down` for a 5xx. */
class ClerkError extends Error {
  constructor(
    message: string,
    readonly revoked = false,
    readonly down = false,
  ) {
    super(message);
  }
}

/** A picture as a data: URL, since the renderer's CSP loads no remote images. */
async function fetchPicture(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return undefined;
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** Brings the app's window forward once the browser has signed it in. */
function bringForward() {
  const win = BrowserWindow.getAllWindows()[0];
  if (win?.isMinimized()) win.restore();
  win?.show();
  app.focus({ steal: true });
}

/**
 * The `--password-store` to start Chromium with on Linux, or undefined to let it choose. Chromium
 * picks the keychain from the desktop's name and knows only GNOME-family desktops and KDE, so
 * Hyprland, Sway, i3, and other window managers get `basic_text` even with gnome-keyring running,
 * and sign-in stays in memory (PLX-808). Those ask for the Secret Service: without one, Chromium
 * has no key and encryption stays unavailable, as before. KDE keeps KWallet. Call before `ready`.
 */
export function passwordStore(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  hasSwitch: boolean,
): string | undefined {
  if (platform !== "linux" || hasSwitch || env["KDE_FULL_SESSION"]) return undefined;
  const desktop = `${env["XDG_CURRENT_DESKTOP"] ?? ""}:${env["DESKTOP_SESSION"] ?? ""}`;
  return /kde|plasma/i.test(desktop) ? undefined : "gnome-libsecret";
}

/**
 * The account's access token, for Parallax Relay (PLX-652). Main only: it never reaches a renderer.
 * Each call takes the relay id of the computer it's for, if any: one still on the development
 * account gets the development session's token while the account moves to production (PLX-1465).
 */
export type Account = {
  accessToken(hostId?: string): Promise<string | undefined>;
  currentToken(hostId?: string): string | undefined;
  /**
   * A token just issued, for one sign-in to a computer on the account (0091), which takes one
   * issued in the last minute. It's never the one the relay gets, nor kept.
   */
  freshToken(hostId?: string): Promise<string | undefined>;
  /** Calls `listener` each time someone signs in here. */
  onSignIn(listener: () => void): void;
  /** Whether nobody is signed in here, on either instance. */
  signedOut(): boolean;
  /** Calls `listener` each time nobody is anymore, by Sign out or because the session was revoked. */
  onSignOut(listener: () => void): void;
  /** Whether the last refresh failed because Clerk didn't answer, rather than being signed out. */
  clerkUnreachable(): boolean;
  /**
   * Says how to read the keys to prove (0116), and reads them now, as after either may have
   * changed, which decides whether the sign-in still has its second step to do.
   */
  readKeys(read: () => Promise<ProofKeys>): Promise<void>;
  /**
   * What shows a computer that this device is on the account (0116), for the keys last read.
   * Nothing for computer `hostId` while it's on the development account.
   */
  proof(hostId?: string): AccountProof | undefined;
  /** What this computer's plxd shows the account's other computers (0116), once there's one. */
  computerProof(): AccountProof | undefined;
  /** Whether finishing the sign-in would give a proof, and nothing went wrong with that yet. */
  canFinish(hostId?: string): boolean;
  /** Calls `listener` each time a sign-in's second step ends, with a proof or refused. */
  onFinish(listener: () => void): void;
  /** The move from the development account to production, while there's one (PLX-1465). */
  move: AccountMove;
};

/**
 * The development session saved before the app moved to production (PLX-1465), kept until the
 * computers on that account have moved. Until the user signs in to production, it's the account.
 */
export type AccountMove = {
  /**
   * Undefined with no development session. `hosts` are the computers it last listed, absent until
   * its list was read once, when every computer counts as still on it.
   */
  pending(): { hosts?: string[]; signedIn: boolean } | undefined;
  /** The development session's access token. */
  developmentToken(): Promise<string | undefined>;
  /**
   * The computers the development account lists now. With production signed in and none left, the
   * move is done and the development session goes.
   */
  listed(hosts: string[]): void;
};

/**
 * Starts the Parallax account (0067): Clerk's OAuth sign-in with PKCE, run from the main process,
 * so the renderer only ever sees the profile. The browser signs in on Clerk's page and comes back
 * to a loopback callback (loopback.ts). The refresh token is kept in one file in userData,
 * encrypted with the OS keychain; where the OS has none (Linux without a keyring), the session
 * lives in memory and ends with the app. Call once the app is ready, as safeStorage needs.
 */
export function startAccount(): Account {
  const api = frontendApi(PUBLISHABLE_KEY);
  // PLX_CLERK_DEVICE_CLIENT_ID names another instance's.
  const deviceClientId = process.env["PLX_CLERK_DEVICE_CLIENT_ID"] ?? DEVICE_CLIENT_IDS[api];
  const file = path.join(app.getPath("userData"), "account");
  // Linux without a keyring falls back to `basic_text`, a hardcoded password: as good as plain
  // text for a refresh token that never expires, so the session stays in memory there.
  const persist =
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");

  const read = (from: string) => {
    try {
      const saved = persist && JSON.parse(safeStorage.decryptString(fs.readFileSync(from)));
      return typeof saved?.refreshToken === "string" && saved.user ? saved : undefined;
    } catch {
      // None yet, or unreadable: signed out.
      return undefined;
    }
  };
  const write = (to: string, next: object | undefined) => {
    if (next && persist)
      fs.writeFileSync(to, safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 });
    else if (!next) fs.rmSync(to, { force: true });
  };

  // The development session through the move to production (PLX-1465), with the computers its
  // account last listed, absent until it was read once, in a file of its own.
  const legacyFile = path.join(app.getPath("userData"), "account-development");
  let legacy: (Session & { hosts?: string[] }) | undefined = read(legacyFile);
  const saveLegacy = (next: typeof legacy) => {
    legacy = next;
    write(legacyFile, next);
  };

  let session: Session | undefined;
  // Whether launch dropped a session from another instance, so the app can say why it's signed
  // out. A sign-in clears it.
  let moved = false;
  const saved = read(file);
  if (saved && issuedBy(saved) === api) session = { ...saved, api };
  else if (saved && issuedBy(saved) === DEVELOPMENT_API)
    saveLegacy({ ...saved, api: DEVELOPMENT_API });
  else if (saved) moved = true;
  const save = (next: Session | undefined) => {
    session = next;
    // Also clears a Supabase session left by an older build (0037), or one an older build saved
    // with `basic_text`.
    write(file, next);
  };
  if (!session) save(undefined);

  // The current access token, a JWT good for a day, kept in memory only.
  let access: { token: string; expiresAt: number } | undefined;
  // Counts sign-ins and sign-outs, so an answer from Clerk for an earlier account is dropped.
  let epoch = 0;

  /** Calls Clerk's token endpoint as the app's public client: an access token, maybe a refresh one. */
  async function token(params: Record<string, string>, base = api, clientId = CLIENT_ID) {
    const res = await fetch(`${base}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, ...params }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof body["access_token"] !== "string") {
      const why = [body["error_description"], body["error"]].find((v) => typeof v === "string");
      throw new ClerkError(
        why ?? t("Clerk answered {{status}}.", { status: res.status }),
        body["error"] === "invalid_grant",
        res.status >= 500,
      );
    }
    const expiresIn = typeof body["expires_in"] === "number" ? body["expires_in"] : 3600;
    return {
      access: { token: body["access_token"], expiresAt: Date.now() + expiresIn * 1000 },
      refreshToken: typeof body["refresh_token"] === "string" ? body["refresh_token"] : undefined,
      idToken: typeof body["id_token"] === "string" ? body["id_token"] : undefined,
    };
  }

  /** Revokes a refresh token of application `clientId`. Resolves to whether Clerk said it did. */
  const revoke = (refreshToken: string, base = api, clientId = CLIENT_ID) =>
    fetch(`${base}/oauth/token/revoke`, {
      method: "POST",
      body: new URLSearchParams({ client_id: clientId, token: refreshToken }),
      signal: AbortSignal.timeout(10_000),
    }).then(
      (res) => res.ok,
      () => false,
    );

  // Whether the last refresh failed because Clerk didn't answer, while signed in (PLX-1351).
  let unreachable = false;
  // One refresh at a time, in turn: Clerk may rotate the refresh token on each use.
  let turn: Promise<unknown> = Promise.resolve();
  /** A new access token from the refresh token, or undefined signed out or failed. */
  function refresh(): Promise<{ token: string; expiresAt: number } | undefined> {
    const next = turn.then(async () => {
      const held = epoch;
      unreachable = false;
      if (!session) return undefined;
      try {
        const fresh = await token({
          grant_type: "refresh_token",
          refresh_token: session.refreshToken,
        });
        if (epoch !== held || !session) return undefined;
        if (fresh.refreshToken) save({ ...session, refreshToken: fresh.refreshToken });
        return fresh.access;
      } catch (error) {
        // A refused connection, a timeout, or a 5xx, while a token it refused says nothing of that.
        unreachable = epoch === held && (!(error instanceof ClerkError) || error.down);
        // Revoked, such as by signing out everywhere: signed out here too.
        if (error instanceof ClerkError && error.revoked && epoch === held) {
          epoch++;
          save(undefined);
          showAccount();
        }
        return undefined;
      }
    });
    turn = next;
    return next;
  }
  let refreshing: Promise<string | undefined> | undefined;
  /** A current access token, refreshed a minute before it expires, or undefined signed out. */
  function accessToken(): Promise<string | undefined> {
    if (access && access.expiresAt - 60_000 > Date.now()) return Promise.resolve(access.token);
    refreshing ??= (async () => {
      const held = epoch;
      const fresh = await refresh();
      if (!fresh || epoch !== held) return undefined;
      access = fresh;
      return access.token;
    })().finally(() => (refreshing = undefined));
    return refreshing;
  }

  // The development session's tokens, as the session's above, from its own instance.
  let legacyAccess: { token: string; expiresAt: number } | undefined;
  let legacyUnreachable = false;
  let legacyTurn: Promise<unknown> = Promise.resolve();
  function legacyRefresh(): Promise<{ token: string; expiresAt: number } | undefined> {
    const next = legacyTurn.then(async () => {
      const held = legacy;
      legacyUnreachable = false;
      if (!held) return undefined;
      try {
        const params = { grant_type: "refresh_token", refresh_token: held.refreshToken };
        const fresh = await token(params, DEVELOPMENT_API, DEVELOPMENT_CLIENT_ID);
        if (legacy !== held) return undefined;
        if (fresh.refreshToken) saveLegacy({ ...held, refreshToken: fresh.refreshToken });
        return fresh.access;
      } catch (error) {
        legacyUnreachable = !(error instanceof ClerkError) || error.down;
        if (error instanceof ClerkError && error.revoked && legacy === held) {
          saveLegacy(undefined);
          showAccount();
        }
        return undefined;
      }
    });
    legacyTurn = next;
    return next;
  }
  async function legacyToken(): Promise<string | undefined> {
    if (legacyAccess && legacyAccess.expiresAt - 60_000 > Date.now()) return legacyAccess.token;
    legacyAccess = await legacyRefresh();
    return legacyAccess?.token;
  }
  /**
   * Whether a call for computer `hostId` takes the development session's token: every computer's
   * does until the development list was read once.
   */
  const onDevelopment = (hostId?: string) =>
    !!legacy &&
    (!session || (hostId !== undefined && (!legacy.hosts || legacy.hosts.includes(hostId))));
  /** Drops the development session once nothing needs it, and revokes it. */
  function dropLegacy() {
    const held = legacy;
    saveLegacy(undefined);
    legacyAccess = undefined;
    if (held) void revoke(held.refreshToken, DEVELOPMENT_API, DEVELOPMENT_CLIENT_ID);
  }

  async function userinfo(bearer: string): Promise<User> {
    const res = await fetch(`${api}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new ClerkError(t("Clerk answered {{status}}.", { status: res.status }));
    const { sub, email, given_name, family_name, picture } = (await res.json()) as User;
    return { sub, email, given_name, family_name, picture };
  }

  // The keys to prove, as hosts.ts last read them, and whether Clerk or the user turned the second
  // step down, which leaves new computers to today's codes until the next try (0116).
  let readKeys: () => Promise<ProofKeys> = async () => ({});
  let keys: ProofKeys = {};
  let refused = false;
  const finished: (() => void)[] = [];
  /** The proof, if it names this device's key, or this computer's relay id. */
  const proofOf = (key: keyof ProofKeys) =>
    keys[key] && session?.proof?.[key] === keys[key] ? session.proof : undefined;
  const provable = () => !!deviceClientId && !!session && !!keys.device;
  /**
   * Whether to ask the user to finish. Starting over changes the device's key alone, and the
   * computers it's asked at want an Allow by then, so that isn't a reason.
   */
  const unfinished = () =>
    provable() && !finishing && !proofOf(keys.computer ? "computer" : "device");
  /** While the user is still in the browser for a sign-in's second step. */
  let finishing = false;

  let shownProfile: Profile | null = null;
  let profile: Profile | null = null;
  const signedOut: (() => void)[] = [];
  const publish = (next: Profile | null) => {
    shownProfile = next;
    profile = next && unfinished() ? { ...next, unfinished: true } : next;
    broadcast("parallax:profile", profile);
    if (!next) for (const listener of signedOut) listener();
  };
  // The last picture fetched, so a profile refresh doesn't fetch it again. A failed fetch isn't
  // kept, so the next refresh tries again.
  let picture: { url: string; data: string } | undefined;
  // Each change gets a number, so a slow picture fetch never overwrites a newer profile.
  let changes = 0;
  function show(user: User) {
    const change = ++changes;
    const firstName = user.given_name?.trim() ?? "";
    const lastName = user.family_name?.trim() ?? "";
    const name = [firstName, lastName].filter(Boolean).join(" ");
    const shown = { firstName, lastName, name, email: user.email ?? "" };
    const url = user.picture?.startsWith("https://") ? user.picture : undefined;
    if (!url || url === picture?.url) return publish({ ...shown, picture: url && picture?.data });
    // The name now, the picture once it's here.
    publish(shown);
    void fetchPicture(url).then((data) => {
      if (data) picture = { url, data };
      if (change === changes) publish({ ...shown, picture: data });
    });
  }

  // When the profile last came from Clerk, so focusing the window refreshes it at most once a
  // minute: a name or picture changed on Clerk's page, or on another device, shows on return.
  let fetchedAt = 0;
  async function refreshProfile() {
    fetchedAt = Date.now();
    void dropStaleProof().catch(() => undefined);
    const held = epoch;
    const bearer = await accessToken();
    if (!bearer || epoch !== held) return;
    try {
      const user = await userinfo(bearer);
      if (epoch !== held || !session) return;
      save({ ...session, user });
      show(user);
    } catch {
      // Offline, or Clerk is down: the saved profile stays.
    }
  }
  let signingKeysAt = -Infinity;
  /**
   * Drops a proof Clerk signed with a key it has since replaced (0116), which no computer can check
   * anymore, so the app asks to finish the sign-in again. Whatever let this device in still does.
   */
  async function dropStaleProof() {
    const proof = session?.proof;
    if (!proof || Date.now() - signingKeysAt < 3_600_000) return;
    signingKeysAt = Date.now();
    const jwks: unknown = await fetch(`${api}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(15_000),
    }).then(
      (res) => (res.ok ? res.json() : undefined),
      () => undefined,
    );
    if (!signedByOldKey(proof.idToken, jwks)) return;
    if (session?.proof !== proof) return;
    const { proof: _stale, ...rest } = session;
    save(rest);
    publish(shownProfile);
  }
  /** Shows the signed-in account: production's, else the development one still kept, else none. */
  function showAccount() {
    const user = session?.user ?? legacy?.user;
    if (user) show(user);
    else publish(null);
  }
  if (session) void refreshProfile();
  if (session ?? legacy) showAccount();
  app.on("browser-window-focus", () => {
    // Back in the app with the second step still open, as after closing its page, so offer it. The
    // page still counts if the user goes back to it.
    if (finishing) {
      finishing = false;
      publish(shownProfile);
    }
    if (session && Date.now() - fetchedAt > 60_000) void refreshProfile();
  });

  const signedIn: (() => void)[] = [];
  // The sign-in waiting for the browser, if any.
  let page: Callback | undefined;

  ipcMain.handle("parallax:profile", () => profile);
  ipcMain.handle("parallax:accountMoved", () => moved);

  /** Clerk's page for a code flow of application `clientId` with PKCE, and what goes with it. */
  function flow(clientId: string, scope: string, more: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const url = (redirectUri: string) => {
      const authorize = new URL(`${api}/oauth/authorize`);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        ...more,
      }).toString();
      return authorize.href;
    };
    const trade = (code: string, redirectUri: string) => {
      const params = { code, code_verifier: verifier, redirect_uri: redirectUri };
      return token({ grant_type: "authorization_code", ...params }, api, clientId);
    };
    return { state, url, trade };
  }

  /** Revokes a refresh token nothing here uses, trying again from memory until Clerk answers. */
  async function dropSpare(refreshToken: string): Promise<boolean> {
    if (await revoke(refreshToken, api, deviceClientId)) return true;
    const again = (wait: number) =>
      setTimeout(async () => {
        if (!(await revoke(refreshToken, api, deviceClientId)))
          again(Math.min(wait * 2, 3_600_000));
      }, wait).unref();
    again(5000);
    return false;
  }

  /**
   * The sign-in's second step (0116): Clerk signs this device's keys into an ID token, which lets
   * it into the account's computers with no code. `sub` is who's signed in. Undefined on an
   * instance with no application for it, or before plxd has a key.
   *
   * Clerk always adds a refresh token, and one could sign other keys in, so it's revoked before
   * anything is kept or used, and if Clerk doesn't confirm that, nothing is.
   */
  async function proofStep(sub: string | undefined) {
    if (!deviceClientId || !sub) return undefined;
    keys = await readKeys();
    if (!keys.device) return undefined;
    refused = false;
    const held = epoch;
    const named = keys;
    const nonce = proofNonce(named);
    const { state, url, trade } = flow(deviceClientId, "openid", { nonce });
    const take = async (code: string, redirectUri: string) => {
      const { idToken, refreshToken } = await trade(code, redirectUri);
      if (refreshToken && !(await dropSpare(refreshToken)))
        return t("Clerk didn't finish the sign-in. Try again in a minute.");
      if (epoch !== held || !session) return t("Sign-in was cancelled.");
      const claims = idToken ? readIdToken(idToken) : {};
      if (!idToken || claims.nonce !== nonce) return t("Clerk's answer doesn't name this device.");
      if (claims.sub !== sub)
        return t("That was another account. Use the one you're signed in with here.");
      save({ ...session, proof: { idToken, ...named } });
      publish(shownProfile);
      return undefined;
    };
    return { state, url, take };
  }
  /** The end of a second step, whose error, if any, was the browser's or Clerk's answer. */
  function ended(current: Callback, error: string | undefined) {
    if (page === current) page = undefined;
    if (!error) bringForward();
    refused = !!error && current.answered();
    finishing = false;
    publish(shownProfile);
    if (!error || refused) for (const listener of finished) listener();
  }

  /** `window.parallax.finishSignIn`: the second step alone, for a sign-in that doesn't have it. */
  ipcMain.handle("parallax:finishSignIn", async () => {
    page?.close();
    // A new token: Clerk's userinfo refuses one from before the last refresh, as `freshToken` makes.
    const bearer = (await refresh())?.token;
    if (!session || !bearer)
      return unreachable
        ? t("Parallax can't reach Clerk, its sign-in service. Try again once it's back.")
        : t("Sign in to Parallax from Profile in the sidebar first.");
    const { sub } = await userinfo(bearer).catch(() => ({ sub: undefined }));
    const step = await proofStep(sub);
    if (!step) return t("Parallax couldn't read this device's key. Try again.");
    const current = await serveCallback(step.state, step.take, undefined, true);
    page = current;
    const failed = await open(step.url(current.redirectUri), current);
    if (failed) return failed;
    const error = await current.done;
    ended(current, error);
    return error;
  });

  /** Opens `url` in the browser, or ends `current`, whose page it is, and says why it couldn't. */
  async function open(url: string, current: Callback): Promise<string | undefined> {
    try {
      await shell.openExternal(url);
      return undefined;
    } catch (error) {
      current.close();
      return t("Couldn't open your browser: {{why}}", { why: (error as Error).message });
    }
  }

  ipcMain.handle("parallax:signIn", async (_event, create: boolean) => {
    // One sign-in at a time, so a late one can't switch accounts.
    page?.close();
    const { state, url, trade } = flow(CLIENT_ID, SCOPES);
    let steps = 1;
    const current = await serveCallback(state, async (code, redirectUri) => {
      const fresh = await trade(code, redirectUri);
      if (!fresh.refreshToken) return t("Clerk sent no refresh token.");
      const user = await userinfo(fresh.access.token);
      if (page !== current) return t("Sign-in was cancelled.");
      epoch++;
      access = fresh.access;
      save({ refreshToken: fresh.refreshToken, user, api });
      moved = false;
      fetchedAt = Date.now();
      finishing = true;
      show(user);
      for (const listener of signedIn) listener();
      // The sign-in stands whatever becomes of the second step.
      const next = await proofStep(user.sub).catch(() => undefined);
      if (!next) {
        finishing = false;
        publish(shownProfile);
        return undefined;
      }
      steps = 2;
      return { state: next.state, take: next.take, url: next.url(redirectUri) } satisfies NextStep;
    });
    page = current;

    const authorize = url(current.redirectUri);
    // Create an account starts on Clerk's sign-up page, which then continues the same sign-in.
    const failed = await open(
      create
        ? `${accountPortal(api)}/sign-up?redirect_url=${encodeURIComponent(authorize)}`
        : authorize,
      current,
    );
    if (failed) return failed;
    const error = await current.first;
    if (steps === 2) void current.done.then((why) => ended(current, why));
    else {
      if (page === current) page = undefined;
      if (!error) bringForward();
    }
    return error;
  });

  // The Account dialog's name and picture, and its Security tab's password, passkeys, devices,
  // and Delete account, are on Clerk's account pages, since an OAuth token can't change the user.
  // Coming back to the app shows the change.
  ipcMain.handle("parallax:editProfile", (_event, page: unknown) =>
    shell.openExternal(`${accountPortal(api)}/user${page === "security" ? "/security" : ""}`),
  );

  ipcMain.handle("parallax:signOut", async () => {
    page?.close();
    const held = session;
    epoch++;
    save(undefined);
    access = undefined;
    // Signing out signs out of the development session too.
    dropLegacy();
    publish(null);
    // Revokes this computer's refresh token only: other devices stay signed in.
    if (held) await revoke(held.refreshToken);
  });

  return {
    accessToken: (hostId) => (onDevelopment(hostId) ? legacyToken() : accessToken()),
    /** The access token while it's fresh, for a call that can't wait; else starts a refresh. */
    currentToken(hostId): string | undefined {
      const [held, renew] = onDevelopment(hostId)
        ? [legacyAccess, legacyToken]
        : [access, accessToken];
      if (held && held.expiresAt - 60_000 > Date.now()) return held.token;
      void renew();
      return undefined;
    },
    freshToken: async (hostId) =>
      (await (onDevelopment(hostId) ? legacyRefresh() : refresh()))?.token,
    onSignIn: (listener) => void signedIn.push(listener),
    signedOut: () => !session && !legacy,
    onSignOut: (listener) => void signedOut.push(listener),
    clerkUnreachable: () => (session ? unreachable : !!legacy && legacyUnreachable),
    async readKeys(read) {
      readKeys = read;
      keys = await read();
      if (!!profile?.unfinished !== unfinished()) publish(shownProfile);
    },
    proof: (hostId) => (onDevelopment(hostId) ? undefined : proofOf("device")),
    computerProof: () => proofOf("computer"),
    canFinish: (hostId) => !onDevelopment(hostId) && provable() && !proofOf("device") && !refused,
    onFinish: (listener) => void finished.push(listener),
    move: {
      pending: () =>
        legacy && { ...(legacy.hosts && { hosts: legacy.hosts }), signedIn: !!session },
      developmentToken: legacyToken,
      listed(hosts) {
        if (!legacy) return;
        if (session && !hosts.length) return dropLegacy();
        if (hosts.join() !== legacy.hosts?.join()) saveLegacy({ ...legacy, hosts });
      },
    },
  };
}
