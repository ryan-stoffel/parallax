import { t } from "i18next";
import { useEffect, useState } from "react";

import type { Carried, ConnectNotice, DeviceHost, LocalNetwork, Profile } from "../preload/bridge";
import { isRelay } from "../preload/routeList";
import { CONNECT_NOTICE_TEXT } from "./alarms";
import { useConnectedNow } from "./ConnectionStatus";
import { localId } from "./hosts";
import { finishStep, signInSteps, useProfile } from "./profile";

// What stands between this computer and the user's other ones (PLX-1995), in one place, so every
// screen says the same thing: Settings > Computers, Parallax Connect, Add a computer, onboarding.
// Each trouble says what's wrong in plain words and names the one action that fixes it.

/** How many computers an account holds. */
export const ACCOUNT_COMPUTERS = 10;

/** The one action that fixes a trouble. `ConnectTroubles` runs it. */
export type Fix =
  | "signIn"
  | "turnOn"
  | "retry"
  | "startService"
  | "networkSettings"
  | "removeComputer"
  | "setUpAgain"
  | "finishSignIn";

export interface Trouble {
  id:
    | "noInternet"
    | "signedOut"
    | "signInExpired"
    | "outage"
    | "tooMany"
    | "connectOff"
    | "notListed"
    | "notOnline"
    | "localNetwork"
    | "finishSignIn";
  title: string;
  body: string;
  fix?: Fix;
  /** Its button's words. */
  action?: string;
  /**
   * Which way it cuts: `both` while no other computer can be used from here either, `in` while
   * this app still reaches them but they can't reach this computer, `slow` while both ways work
   * the long way round, `some` while only the computers that say so wait on it.
   */
  cuts: "both" | "in" | "slow" | "some";
  /** With `in`: Network access is off too, so nothing reaches this computer on its own network. */
  closed?: boolean;
}

/** What `hereTroubles` reads about this computer. Undefined fields aren't known yet. */
export interface HereFacts {
  /** This computer's name. */
  name: string;
  /** The signed-in account: null while signed out, undefined until main says. */
  profile: Profile | null | undefined;
  /** Signed out without the user choosing to. */
  expired?: boolean;
  /** `navigator.onLine`. */
  online: boolean;
  /** Whether Parallax Connect is on here: plxd's `relay` and `remote`. */
  connect?: boolean;
  /** Whether Network access is on here: plxd's `remote`, without which it listens on no network. */
  remote?: boolean;
  /** Whether plxd holds its link to Parallax Connect. */
  linked?: boolean;
  /** Why it doesn't, in plxd's words. */
  linkProblem?: string;
  notice?: ConnectNotice | null;
  /** How many computers the account lists, and whether this one is among them. */
  listed?: { count: number; here: boolean };
  localNetwork?: LocalNetwork;
}

/**
 * What's wrong with this computer's side of Parallax Connect, the most basic first. A cause hides
 * what it explains: signed out says nothing of Connect being off. The Local Network trouble only
 * slows things down, so it's listed with any other.
 */
export function hereTroubles(h: HereFacts): Trouble[] {
  const found: Trouble[] = [];
  const blocker = ((): Trouble | undefined => {
    if (!h.online)
      return {
        id: "noInternet",
        title: t("No internet"),
        body: t(
          "{{name}} isn't on any network, so your other computers are out of reach. They come back by themselves.",
          { name: h.name },
        ),
        fix: "retry",
        action: t("Try again"),
        cuts: "both",
      };
    if (h.profile === null)
      return h.expired
        ? {
            id: "signInExpired",
            title: t("Your sign-in expired"),
            body: t("Sign in again and your computers reconnect by themselves."),
            fix: "signIn",
            action: t("Sign in again"),
            cuts: "both",
          }
        : {
            id: "signedOut",
            title: t("Sign in to connect your computers"),
            body: `${t(
              "Every computer signed in to your Parallax account shows up here, ready to use. There's nothing else to set up.",
            )} ${signInSteps()}`,
            fix: "signIn",
            action: t("Sign in"),
            cuts: "both",
          };
    // The same words as the notice's toast (alarms.ts).
    if (h.notice === "relay" || h.notice === "clerk")
      return { id: "outage", ...CONNECT_NOTICE_TEXT[h.notice], cuts: "both" };
    // The next try by itself is minutes away, so this one can be tried now.
    if (h.notice === "paused")
      return {
        id: "outage",
        ...CONNECT_NOTICE_TEXT.paused,
        fix: "retry",
        action: t("Try again"),
        cuts: "both",
      };
    if (h.connect === false && h.listed && !h.listed.here && h.listed.count >= ACCOUNT_COMPUTERS)
      return {
        id: "tooMany",
        title: t("Your account is full"),
        body: t(
          "An account holds {{limit}} computers. Remove one you no longer use to add {{name}}.",
          { limit: ACCOUNT_COMPUTERS, name: h.name },
        ),
        fix: "removeComputer",
        action: t("Choose one to remove"),
        cuts: "in",
      };
    if (h.connect === false)
      return {
        id: "connectOff",
        title: t("Parallax Connect is off on {{name}}", { name: h.name }),
        body:
          h.remote === false
            ? t("Your other computers and your phone can't reach {{name}} until it's on.", {
                name: h.name,
              })
            : t(
                "Your other computers and your phone can't reach {{name}} from other networks until it's on. Ones already signed in still can on the same network.",
                { name: h.name },
              ),
        fix: "turnOn",
        action: t("Turn on"),
        cuts: "in",
      };
    if (h.notice === "notListed")
      return {
        id: "notListed",
        ...CONNECT_NOTICE_TEXT.notListed,
        fix: "setUpAgain",
        action: t("Set up again"),
        cuts: "in",
      };
    if (h.connect && h.linked === false && h.linkProblem)
      return {
        id: "notOnline",
        title: t("{{name}} can't get to Parallax Connect", { name: h.name }),
        body: t(
          "Your other computers can't reach it from other networks right now. Parallax keeps trying.",
        ),
        fix: "retry",
        action: t("Try again"),
        cuts: "in",
      };
    return undefined;
  })();
  if (blocker)
    found.push(
      blocker.cuts === "in" && h.remote === false ? { ...blocker, closed: true } : blocker,
    );
  // Everything that worked before still works, so it's one calm row, whatever else is listed.
  if (h.profile?.unfinished)
    found.push({
      id: "finishSignIn",
      title: t("Finish signing in"),
      body: finishStep(),
      fix: "finishSignIn",
      action: t("Finish signing in"),
      cuts: "some",
    });
  if (h.localNetwork === "service")
    found.push({
      id: "localNetwork",
      title: t("macOS is keeping Parallax off your local network"),
      body: t(
        "Computers in the same room connect the long way round, which is slower. Fix now moves Parallax to its background service.",
      ),
      fix: "startService",
      action: t("Fix now"),
      cuts: "slow",
    });
  if (h.localNetwork === "denied")
    found.push({
      id: "localNetwork",
      title: t("macOS is keeping Parallax off your local network"),
      body: t(
        "Computers in the same room connect the long way round, which is slower. In System Settings, go to Privacy & Security, then Local Network, and turn on plxd, which is Parallax's background service.",
      ),
      fix: "networkSettings",
      action: t("Open System Settings"),
      cuts: "slow",
    });
  return found;
}

/**
 * How a connection travels, in the plain names every screen uses. `carried` is the faster way a
 * relay route's messages go now (0118), which only a computer's card names.
 */
export function routeWords(route: string | undefined, carried?: Carried): string | undefined {
  if (route === undefined) return undefined;
  // Its messages left the relay for a faster way (0118).
  if (carried) return carried === "udp" ? t("Fast route through Parallax Connect") : t("Direct");
  if (isRelay(route)) return t("Through Parallax Connect");
  const host = route.replace(/^\[|\](:\d+)?$/g, "").replace(/:\d+$/, "");
  if (
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^fd7a:115c:a1e0:/i.test(host) ||
    host.endsWith(".ts.net")
  )
    return "Tailscale";
  const local =
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/.test(host) ||
    /^(f[cd]|fe80)/i.test(host) ||
    host === "localhost" ||
    host.endsWith(".local");
  return local ? t("Same network") : t("Direct");
}

// Whether the user signed out themselves, kept so a later launch can tell an expired sign-in.
const ACCOUNT_KEY = "parallax.account";

/** Signs out, and remembers the user chose to, so nothing calls it an expired sign-in. */
export function signOut() {
  localStorage.setItem(ACCOUNT_KEY, "out");
  return window.parallax.signOut();
}

const changes = new EventTarget();
/** Reads this computer's settings again in every `useHere`, after something changed them. */
export const hereChanged = () => changes.dispatchEvent(new Event("change"));
/** Hears `hereChanged`, for what else reads this computer's settings. Returns the unsubscribe. */
export function onHereChanged(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

/** This computer's facts for `hereTroubles`, kept current. */
export function useHere(): HereFacts & { requireApproval?: boolean } {
  const profile = useProfile();
  const connected = useConnectedNow(localId);
  const [name, setName] = useState(() => t("This computer"));
  useEffect(() => window.parallax.onLocalName(setName), []);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const read = () => setOnline(navigator.onLine);
    addEventListener("online", read);
    addEventListener("offline", read);
    return () => {
      removeEventListener("online", read);
      removeEventListener("offline", read);
    };
  }, []);
  const [notice, setNotice] = useState<ConnectNotice | null>(null);
  useEffect(() => window.parallax.onConnectNotice(setNotice), []);
  const [localNetwork, setLocalNetwork] = useState<LocalNetwork>("unknown");
  useEffect(() => window.parallax.onLocalNetwork(setLocalNetwork), []);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (profile) localStorage.setItem(ACCOUNT_KEY, "in");
    setExpired(profile === null && localStorage.getItem(ACCOUNT_KEY) === "in");
  }, [profile]);

  const [settings, setSettings] = useState<{
    connect: boolean;
    remote: boolean;
    requireApproval?: boolean;
  }>();
  const [link, setLink] = useState<{ linked: boolean; problem?: string }>();
  const [listed, setListed] = useState<{ count: number; here: boolean }>();
  const [read, setRead] = useState(0);
  useEffect(() => {
    const again = () => setRead((n) => n + 1);
    changes.addEventListener("change", again);
    // The link comes up some seconds after Connect turns on, and drops with the network.
    const timer = setInterval(again, 15_000);
    return () => {
      changes.removeEventListener("change", again);
      clearInterval(timer);
    };
  }, []);
  const signedIn = !!profile;
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void window.parallax.request(localId, "host/settings/get", {}).then((answer) => {
      if (!current || "error" in answer) return;
      const { relay, remote } = answer.result;
      const { requireApproval } = answer.result as { requireApproval?: boolean };
      setSettings({
        connect: !!relay && !!remote,
        remote: !!remote,
        ...(requireApproval !== undefined && { requireApproval }),
      });
    });
    void window.parallax.request(localId, "remote/sessions", {}).then((answer) => {
      if (!current || "error" in answer) return;
      const { relay } = answer.result;
      setLink({ linked: !!relay?.connected, ...(relay?.problem && { problem: relay.problem }) });
    });
    if (signedIn)
      void window.parallax.relayHosts().then((hosts) => {
        if (current && typeof hosts !== "string")
          setListed({ count: hosts.length, here: hosts.some((h) => h.thisComputer) });
      });
    return () => {
      current = false;
    };
  }, [connected, read, signedIn]);

  return {
    name,
    profile,
    expired,
    online,
    notice,
    localNetwork,
    ...(connected && settings),
    ...(connected && link && { linked: link.linked }),
    ...(connected && link?.problem && { linkProblem: link.problem }),
    ...(listed && { listed }),
  };
}

/**
 * Turns Parallax Connect on for this computer: adds it to the account, then lets signed-in devices
 * reach it. Resolves to why it couldn't.
 */
export async function turnOnConnect(): Promise<string | undefined> {
  const failed = await window.parallax.registerRelay();
  if (failed) return failed;
  const answer = await window.parallax.request(localId, "host/settings/set", {
    relay: true,
    remote: true,
  });
  hereChanged();
  return "error" in answer ? answer.error.message : undefined;
}

/**
 * Under an Allow question: why it was asked, shown only once the computer that asked is known to
 * have Require approval on. An older device, an older plxd, a sign-in that isn't finished and Use
 * a code instead all ask with it off, and then this says nothing.
 */
export function ApprovalHint({ host }: { host: string }) {
  const [local, setLocal] = useState<string>();
  const [devices, setDevices] = useState<DeviceHost[]>([]);
  const [on, setOn] = useState(false);
  useEffect(() => window.parallax.onLocalName(setLocal), []);
  useEffect(() => window.parallax.onDevices(setDevices), []);
  // The question names the computer that asked, and two can share a name: then nobody can say
  // which one asked, and this says nothing.
  const named = devices.filter((d) => d.id.startsWith("account:") && d.name === host);
  const id =
    host === local
      ? named.length
        ? undefined
        : localId
      : named.length === 1
        ? named[0]?.id
        : undefined;
  useEffect(() => {
    setOn(false);
    if (!id) return;
    let current = true;
    void window.parallax.request(id, "host/settings/get", {}).then((answer) => {
      if (current && "result" in answer)
        setOn((answer.result as { requireApproval?: boolean }).requireApproval === true);
    });
    return () => {
      current = false;
    };
  }, [id]);
  if (!on) return null;
  return (
    <p className="mt-3 text-meta text-faint-foreground">
      {t("Asked because Require approval for new devices is on.")}
    </p>
  );
}
