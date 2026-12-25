import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { t } from "i18next";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Profile } from "../preload/bridge";
import { serveCallback, type Callback } from "./loopback";
import { broadcast } from "./windows";
import { previewSessions } from "./previewTunnel";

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
  email?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
};

/**
 * What the app keeps, encrypted: the refresh token, the user, to show before Clerk answers, and
 * the Frontend API that issued them. One saved before the app kept it is the development
 * instance's (PLX-1049), which is kept beside production's until its computers move (PLX-1465).
 * A session from any other instance is signed out.
 */
type Session = { refreshToken: string; user: User; api: string };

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
  const win = BrowserWindow.getAllWindows().find(
    (w) => !previewSessions.has(w.webContents.session),
  );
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
  /** Whether the last refresh failed because Clerk didn't answer, rather than being signed out. */
  clerkUnreachable(): boolean;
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
    };
  }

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
    if (held)
      void fetch(`${DEVELOPMENT_API}/oauth/token/revoke`, {
        method: "POST",
        body: new URLSearchParams({ client_id: DEVELOPMENT_CLIENT_ID, token: held.refreshToken }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
  }

  async function userinfo(bearer: string): Promise<User> {
    const res = await fetch(`${api}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new ClerkError(t("Clerk answered {{status}}.", { status: res.status }));
    const { email, given_name, family_name, picture } = (await res.json()) as User;
    return { email, given_name, family_name, picture };
  }

  let profile: Profile | null = null;
  const publish = (next: Profile | null) => {
    profile = next;
    broadcast("parallax:profile", profile);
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
  /** Shows the signed-in account: production's, else the development one still kept, else none. */
  function showAccount() {
    const user = session?.user ?? legacy?.user;
    if (user) show(user);
    else publish(null);
  }
  if (session) void refreshProfile();
  if (session ?? legacy) showAccount();
  app.on("browser-window-focus", () => {
    if (session && Date.now() - fetchedAt > 60_000) void refreshProfile();
  });

  const signedIn: (() => void)[] = [];
  // The sign-in waiting for the browser, if any.
  let page: Callback | undefined;

  ipcMain.handle("parallax:profile", () => profile);
  ipcMain.handle("parallax:accountMoved", () => moved);

  ipcMain.handle("parallax:signIn", async (_event, create: boolean) => {
    // One sign-in at a time, so a late one can't switch accounts.
    page?.close();
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const current = await serveCallback(state, async (code) => {
      const fresh = await token({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: current.redirectUri,
      });
      if (!fresh.refreshToken) return t("Clerk sent no refresh token.");
      const user = await userinfo(fresh.access.token);
      if (page !== current) return t("Sign-in was cancelled.");
      epoch++;
      access = fresh.access;
      save({ refreshToken: fresh.refreshToken, user, api });
      moved = false;
      fetchedAt = Date.now();
      show(user);
      for (const listener of signedIn) listener();
      return undefined;
    });
    page = current;

    const authorize = new URL(`${api}/oauth/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: current.redirectUri,
      scope: SCOPES,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    }).toString();
    // Create an account starts on Clerk's sign-up page, which then continues the same sign-in.
    const url = create
      ? `${accountPortal(api)}/sign-up?redirect_url=${encodeURIComponent(authorize.href)}`
      : authorize.href;
    try {
      await shell.openExternal(url);
    } catch (error) {
      current.close();
      return t("Couldn't open your browser: {{why}}", { why: (error as Error).message });
    }
    const error = await current.done;
    if (page === current) page = undefined;
    if (!error) bringForward();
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
    if (held)
      await fetch(`${api}/oauth/token/revoke`, {
        method: "POST",
        body: new URLSearchParams({ client_id: CLIENT_ID, token: held.refreshToken }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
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
    clerkUnreachable: () => (session ? unreachable : !!legacy && legacyUnreachable),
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
