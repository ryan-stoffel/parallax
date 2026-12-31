// The Parallax account (0067), signed in as the desktop app signs in: the app is an OAuth client
// of Clerk, with PKCE. Clerk's hosted page does the rest (GitHub, Google, Apple, email, sign-up,
// and consent) in a sheet that shares Safari's cookies, and sends it back to `REDIRECT`, which
// the sheet hands to the app (modules/pinned-tls). A loopback redirect, as the desktop's, would
// load a plain-HTTP page, which iOS 27 warns about. The refresh token and the last userinfo stay in the
// Keychain on this phone only; the access token, a JWT good for a day, stays in memory. The
// account's name, password, and deletion are on Clerk's account pages, since an OAuth token
// can't change the user. Deletion opens that page in the sign-in sheet, where the user is signed
// in already, and the phone refreshes its token before and after to learn how it ended (PLX-1608).
// A sign-in goes on to a second page, on which Clerk names this phone's key (0116, proveKey.ts).
import { t } from "i18next";
import * as SecureStore from "expo-secure-store";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { authorize } from "../modules/pinned-tls";
import { signedByOldKey } from "../../desktop/src/preload/accountProof";
import type { AccountProof } from "../../desktop/src/protocol/generated/protocol";
import { deviceThumbprint } from "./accountHosts";
import { keychain } from "./host";
import { ClerkError, deleteOnClerk, MOVED, refreshOrSignOut, restore, type Deletion, type Refreshed } from "./clerkSession";
import { codeFlow, deviceClientId, proveKey, type Clerk } from "./proveKey";
import { forgetThreadStatus } from "./push";
import { UserRound } from "lucide-react-native";

import { initials } from "../../desktop/src/renderer/attention";

import { font } from "./theme";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button, Icon, Mark, SkyBanner, T, useColors } from "./ui";

// The Clerk instance and the desktop app's OAuth application there, both public (desktop:
// main/account.ts): production's (PLX-1049). The phone signs in as the same application.
// EXPO_PUBLIC_CLERK_API and EXPO_PUBLIC_CLERK_CLIENT_ID point a build at another instance, such as
// the development one.
const PUBLISHABLE_KEY = "pk_live_Y2xlcmsucGFyYWxsYXguY29kZXMk";
const CLIENT_ID = process.env.EXPO_PUBLIC_CLERK_CLIENT_ID ?? "mp9Q72aAbB0LC83O";
const SCOPES = "profile email offline_access";
const KEY = "account";

/**
 * The Frontend API a publishable key names: base64 of `<host>$` after `pk_test_` or `pk_live_`. A
 * test's bundle names its own stand-in (apps/mobile/e2e/android.mjs).
 */
const API =
  process.env.EXPO_PUBLIC_CLERK_API ??
  `https://${atob(PUBLISHABLE_KEY.replace(/^pk_(test|live)_/, "")).replace(/\$$/, "")}`;
/** Clerk's Account Portal beside it: `<slug>.accounts.dev`, or `accounts.<domain>`. */
export const PORTAL =API.replace("://clerk.", "://accounts.").replace(/\.clerk\.accounts\.dev$/, ".accounts.dev");
/** The account's security page there: its password, its passkeys, and Delete account. */
export const SECURITY = `${PORTAL}/user/security`;

/** What Clerk's userinfo says of the user, as much as the app shows. */
interface User {
  sub?: string;
  email?: string;
  given_name?: string;
  family_name?: string;
  /** The profile picture's URL, from the sign-in provider. */
  picture?: string;
}

/** What the Keychain keeps, with the Frontend API that issued it (PLX-1049). */
interface Session {
  refreshToken: string;
  user: User;
  api: string;
  /** What shows the account's computers that this phone's key is on the account (0116). */
  proof?: AccountProof;
}

/** Posts `form` to one of Clerk's OAuth endpoints. Throws `ClerkError` with its reason. */
async function post(path: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/oauth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return body;
  const why = [body["error_description"], body["error"]].find((v) => typeof v === "string");
  throw new ClerkError(String(why ?? t("Clerk answered {{status}}.", { status: res.status })), body["error"] === "invalid_grant");
}

const clerk: Clerk = { api: API, open: authorize, post };

/** The tokens in Clerk's answer. */
function tokens(body: Record<string, unknown>) {
  if (typeof body["access_token"] !== "string") throw new ClerkError(t("Clerk answered {{status}}.", { status: 200 }));
  const expiresIn = typeof body["expires_in"] === "number" ? body["expires_in"] : 3600;
  return {
    access: { token: body["access_token"], expiresAt: Date.now() + expiresIn * 1000 },
    refreshToken: typeof body["refresh_token"] === "string" ? body["refresh_token"] : undefined,
  };
}

async function userinfo(bearer: string): Promise<User> {
  const res = await fetch(`${API}/oauth/userinfo`, { headers: { Authorization: `Bearer ${bearer}` } });
  if (!res.ok) throw new ClerkError(t("Clerk answered {{status}}.", { status: res.status }));
  const { sub, email, given_name, family_name, picture } = (await res.json()) as User;
  return { sub, email, given_name, family_name, picture };
}

interface AccountValue {
  /** Undefined while the Keychain is read, null signed out. */
  user: User | null | undefined;
  /** Why the phone is signed out, when it wasn't the user's doing. */
  notice?: string;
  signIn: (create: boolean) => Promise<string | undefined>;
  signOut: () => Promise<void>;
  /**
   * Shows Clerk's security page, whose Delete account button deletes the account, in the sign-in
   * sheet, and says how it ended (`deleteOnClerk`). A deleted account leaves the phone signed out
   * with a notice, and one still there leaves it as it was.
   */
  deleteAccount: () => Promise<Deletion>;
  /**
   * A current access token, for Parallax Relay, or undefined signed out. With `fresh`, a new one
   * from Clerk, as an account's computer takes only a token issued in the last minute (0091).
   */
  accessToken: (fresh?: boolean) => Promise<string | undefined>;
  /** What shows a computer that this phone's key `device` is on the account, once there's one (0116). */
  proof: (device: string) => AccountProof | undefined;
  /**
   * The second step of the sign-in alone, for one that doesn't have it: undefined on an instance of
   * Clerk's without it. Resolves to why it failed, for people, or undefined.
   */
  finishSignIn?: () => Promise<string | undefined>;
}

const AccountContext = createContext<AccountValue | null>(null);
export const useAccount = () => useContext(AccountContext)!;

export function AccountProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>();
  const [notice, setNotice] = useState<string>();
  // The latest session and token, for refreshes from callbacks that outlive a render, and the
  // refresh under way: one at a time, so a rotated refresh token is never used twice.
  const latest = useRef<{ session?: Session | null; access?: { token: string; expiresAt: number } }>({});
  const refreshing = useRef<Promise<unknown>>(Promise.resolve());
  /** Clerk's deletion page closed and Clerk hasn't answered since, so the next refresh decides. */
  const unconfirmed = useRef(false);
  /** When `currentProof` last read the keys Clerk signs with. */
  const signingKeysAt = useRef(-Infinity);
  latest.current.session = session;
  const setAccess = (access: { token: string; expiresAt: number } | undefined) => {
    latest.current.access = access;
  };

  const save = async (next: Session) => {
    latest.current.session = next;
    setSession(next);
    await SecureStore.setItemAsync(KEY, JSON.stringify(next), keychain);
  };

  /** The only way a session ends here, so the account's thread names and push keys always go too. */
  const endSession = async () => {
    setAccess(undefined);
    latest.current.session = null;
    setSession(null);
    await SecureStore.deleteItemAsync(KEY, keychain);
    await forgetThreadStatus();
  };

  useEffect(() => {
    void SecureStore.getItemAsync(KEY, keychain).then(
      async (raw) => {
        const { session, moved } = restore<Session>(raw, API);
        if (!moved) return setSession(session);
        // Signed in to another Clerk instance, as before the move to production: signed out.
        setNotice(t(MOVED));
        await endSession();
      },
      () => setSession(null),
    );
  }, []);

  const value: AccountValue = {
    user: session === undefined ? undefined : (session?.user ?? null),
    notice,

    async signIn(create) {
      try {
        // Create an account starts on Clerk's sign-up page, which then continues the same sign-in.
        const signUp = (page: string) => `${PORTAL}/sign-up?redirect_url=${encodeURIComponent(page)}`;
        const fresh = tokens(await codeFlow(clerk, CLIENT_ID, { scope: SCOPES }, create ? signUp : undefined));
        if (!fresh.refreshToken) return t("Clerk sent no refresh token.");
        const user = await userinfo(fresh.access.token);
        const next: Session = { refreshToken: fresh.refreshToken, user, api: API };
        // Kept before the second page, so quitting the app on it doesn't undo the sign-in.
        await SecureStore.setItemAsync(KEY, JSON.stringify(next), keychain);
        // Before the phone counts as signed in, so its first computer already gets the proof. The
        // sign-in stands without one, and Settings offers this step again.
        const proof = deviceClientId(API) && (await deviceThumbprint().then((key) => proveKey(clerk, key, user.sub)).catch(() => undefined));
        setAccess(fresh.access);
        setNotice(undefined);
        await save({ ...next, ...(proof && { proof }) });
        return undefined;
      } catch (e) {
        return cancelled(e) ? undefined : (e as Error).message;
      }
    },

    proof: (device) => {
      const proof = latest.current.session?.proof;
      return proof?.device === device ? proof : undefined;
    },

    finishSignIn: !deviceClientId(API) ? undefined : async () => {
      const bearer = await value.accessToken();
      if (!bearer) return t("Sign in to Parallax again.");
      try {
        const { sub } = await userinfo(bearer);
        const proof = await proveKey(clerk, await deviceThumbprint(), sub);
        const held = latest.current.session;
        if (held) await save({ ...held, proof });
        return undefined;
      } catch (e) {
        return cancelled(e) ? undefined : (e as Error).message;
      }
    },

    async signOut() {
      const held = session;
      await endSession();
      // Revokes this phone's refresh token only: other devices stay signed in.
      if (held)
        await post("token/revoke", { client_id: CLIENT_ID, token: held.refreshToken }).catch(() => undefined);
    },

    async deleteAccount() {
      const outcome = await deleteOnClerk(
        async () => (await queued(true)).state,
        // The page never sends the sheet back, so it ends when the user closes it.
        () => authorize(SECURITY).then(
          () => undefined,
          () => undefined,
        ),
      );
      if (outcome === "deleted") setNotice(t("Your Parallax account was deleted."));
      unconfirmed.current = outcome === "unconfirmed";
      return outcome;
    },

    async accessToken(fresh = false) {
      const answer = await queued(fresh);
      return answer.state === "valid" ? answer.value : undefined;
    },
  };

  /** A refresh after the one under way. */
  function queued(fresh: boolean) {
    const next = refreshing.current.then(() => refresh(fresh));
    refreshing.current = next.catch(() => undefined);
    return next;
  }

  /**
   * The proof the phone holds, unless Clerk signed it with a key it has since replaced (0116): no
   * computer can check that one anymore, so Settings offers the step again. Looked at once an hour.
   */
  async function currentProof() {
    if (latest.current.session?.proof && Date.now() - signingKeysAt.current > 3_600_000) {
      signingKeysAt.current = Date.now();
      const jwks = await fetch(`${API}/.well-known/jwks.json`).then(
        (res) => (res.ok ? res.json() : undefined) as Promise<unknown>,
        () => undefined,
      );
      const held = latest.current.session?.proof;
      if (held && signedByOldKey(held.idToken, jwks)) return undefined;
    }
    return latest.current.session?.proof;
  }

  async function refresh(fresh: boolean): Promise<Refreshed<string>> {
    const { access, session } = latest.current;
    if (!fresh && access && access.expiresAt - 60_000 > Date.now()) return { state: "valid", value: access.token };
    if (!session) return { state: "refused" };
    const answer = await refreshOrSignOut(async () => {
      const answer = tokens(await post("token", { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: session.refreshToken }));
      setAccess(answer.access);
      // Each refresh also refreshes the profile, so a sign-in from before the picture gets it.
      const user = await userinfo(answer.access.token).catch(() => session.user);
      const proof = await currentProof();
      const refreshToken = answer.refreshToken ?? session.refreshToken;
      await save({ refreshToken, user, api: session.api, ...(proof && { proof }) });
      return answer.access.token;
    }, endSession);
    // The first answer from Clerk after an unconfirmed deletion settles it.
    if (answer.state === "refused" && unconfirmed.current) setNotice(t("Your Parallax account was deleted."));
    if (answer.state !== "unreachable") unconfirmed.current = false;
    return answer;
  }
  return <AccountContext value={value}>{children}</AccountContext>;
}

/** What the step left of a sign-in is for, said beside its button (0116). */
export const finishStep = () =>
  t("Allow Parallax once more in your browser, so your computers trust this one without asking for a code.");

/** Whether the user closed Clerk's page, which needs no message. */
const cancelled = (e: unknown) => (e as { code?: string }).code === "ERR_CANCELED";

export function SignIn() {
  const c = useColors();
  const { signIn, notice } = useAccount();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const go = async (create: boolean) => {
    setBusy(true);
    setError(undefined);
    setError(await signIn(create));
    setBusy(false);
  };
  return (
    <View style={[styles.page, { backgroundColor: c.background }]}>
      <SkyBanner bar={insets.top + 64} solid={insets.top + 64} fade={180} />
      <View style={{ flex: 1, justifyContent: "center", gap: 14 }}>
        <Mark size={56} />
        <Text style={{ fontFamily: font.brand, fontSize: 34, color: c.foreground, marginTop: 10 }}>
          Parallax
        </Text>
        <T muted style={{ fontSize: 17, lineHeight: 25 }}>
          {t("Every thread on every one of your computers, from your phone.")}
        </T>
      </View>
      <View style={{ gap: 12 }}>
        <Button
          label={busy ? t("Signing in…") : t("Sign in")}
          primary
          disabled={busy}
          onPress={() => void go(false)}
        />
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void go(true)}
          style={{ alignSelf: "center", padding: 10 }}
        >
          <T style={{ fontSize: 15, color: c.accent }}>{t("Create an account")}</T>
        </Pressable>
        {deviceClientId(API) && (
          <T muted style={{ fontSize: 13, lineHeight: 18, textAlign: "center" }}>
            {t("Your browser asks you to allow Parallax twice: once to sign in, and once so your computers trust this one.")}
          </T>
        )}
        {error ? (
          <T alert style={{ color: c.danger, fontSize: 14, textAlign: "center" }}>
            {error}
          </T>
        ) : (
          notice && (
            <T muted style={{ fontSize: 14, textAlign: "center" }}>
              {notice}
            </T>
          )
        )}
      </View>
    </View>
  );
}

/** The user's full name, or undefined when Clerk has none. */
export const nameOf = (user: User | null | undefined) =>
  [user?.given_name, user?.family_name].filter(Boolean).join(" ") || undefined;

/**
 * The signed-in user's profile picture, as round as iOS draws one: their picture, else their
 * initials, else (signed out, as the development shortcut is) a person.
 */
export function Avatar({ size = 36 }: { size?: number }) {
  const c = useColors();
  const { user } = useAccount();
  const name = nameOf(user);
  const shape = { width: size, height: size, borderRadius: size / 2 };
  if (user?.picture) return <Image source={{ uri: user.picture }} style={[shape, { backgroundColor: c.selected }]} />;
  return (
    <View style={[shape, { alignItems: "center", justifyContent: "center", backgroundColor: name ? c.accent : c.selected }]}>
      {name ? (
        <T style={{ color: "#ffffff", fontSize: size * 0.38, fontWeight: "600" }}>{initials(name)}</T>
      ) : (
        <Icon icon={UserRound} size={size * 0.5} color={c.mutedForeground} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 28, paddingTop: 80, paddingBottom: 56 },
});
