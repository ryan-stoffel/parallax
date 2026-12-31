import { t } from "i18next";
import { onHereChanged } from "../connectHealth";
import {
  Activity,
  Copy,
  KeyRound,
  Laptop,
  Plus,
  QrCode as QrCodeIcon,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Trans } from "react-i18next";

import { msg } from "../../i18n";

import type { ConnectState, RevokeAlso } from "../../preload/bridge";
import { HOSTED_CLIENT_NAME, isHostedSession } from "../../preload/hostedClient";
import type {
  HostSettings,
  RelayCheckPart,
  RelayCheckResult,
  RelayHost,
  RemotePairResult,
  RemoteSession,
  RemoteSessionsResult,
} from "../../protocol/generated/protocol";
import { useCopy } from "../AgentChat";
import { HOSTED_READ_ONLY } from "../guestLinks";
import { useConnectedNow, useShownConnection } from "../ConnectionStatus";
import { localId } from "../hosts";
import { dismiss, notify } from "../notifications";
import { signInSteps, useProfile } from "../profile";
import { ParallaxMark } from "../logos";
import { QrCode } from "../QrCode";
import { ConfirmDialog, Dialog, IconButton } from "../ui";
import { AccessRow, badge, card, CollapsibleCard } from "./connectionParts";
import {
  ConfirmRemove,
  outlineButton,
  primaryButton,
  quietButton,
  rowField,
  StatusDot,
  Switch,
} from "./parts";
import { RevokeDialog } from "./RevokeDialog";

/** A SHA-256 fingerprint in hex as browsers show it: `AB CD …`. */
const fingerprint = (hex: string) => hex.toUpperCase().match(/../g)!.join(" ");

/** What a paired computer can do, said where a pairing code is shown. Shown with `t`. */
const GRANTS = msg(
  "A paired computer has full control of this one: it can run agents and commands with full access, open terminals, change settings, and pair other computers, until you make it read-only. Share the code only with your own computers.",
);

/**
 * Why read-only is for good: it belongs to the device's key, and only a new key has full access
 * (0091). Shown with `t`.
 */
const READ_ONLY_FOR_GOOD = msg(
  "This can't be undone. To give it full access, revoke it, then pair it again, or choose Start over with a new key in that device's Settings. From then on, your computers ask you before letting in a new device.",
);

/** How the connection check names a part. Shown with `t`. */
const CHECK_PARTS: Record<RelayCheckPart, string> = {
  signIn: msg("Sign-in"),
  relay: "Parallax Connect",
  listener: msg("Listener"),
  stream: msg("Stream"),
};

/** How many computers an account's relay holds. */
const ACCOUNT_COMPUTERS = 10;

/** How long after a sign-in plxd may still be turning `relay` on. */
const SETTLE_MS = 30_000;
/** When a sign-in was last seen, by either Connections page, so one opened just after it waits too. */
let signedInAt = -SETTLE_MS;
// The sign-in wizard can publish while Sharing & access is mounted underneath.
const localAccess = new EventTarget();

/** The account as Settings' Connections pages use it: whether it's signed out, and Sign in. */
export function useAccountSignIn() {
  const profile = useProfile();
  const [signingIn, setSigningIn] = useState(false);
  const signIn = async () => {
    setSigningIn(true);
    const failed = await window.parallax.signIn(false);
    setSigningIn(false);
    if (failed) notify({ tone: "error", title: t("Couldn't sign in"), body: failed });
  };
  return {
    signedIn: !!profile,
    signedOut: profile === null,
    signingIn,
    onSignIn: () => void signIn(),
  };
}

function relayPreferences({ relayPush, relayWebhooks }: HostSettings) {
  return relayPush !== undefined && relayWebhooks !== undefined
    ? { relayPush, relayWebhooks }
    : undefined;
}

/**
 * How computers reach this one, read from the local plxd, with what changes it: Parallax Connect,
 * its `relay`, which registers it with Parallax Relay (PLX-652); pairing on the same
 * network, its `remote` (PLX-641, 0065), and Open in a browser, its `remoteWeb` (PLX-651);
 * Parallax on the web, its `hostedClient` (0108); its `localhostSites` (0117); and
 * `agentWork` (0101), which it and pairing change in each other. With them, the devices paired with
 * or signed in to this computer, which can be revoked or made read-only (PLX-1364), a pairing code
 * while one is on show, and the account's computers on the relay while Parallax Connect is on.
 *
 * Signing in registers this computer, and plxd then turns `relay` on, which nothing tells the app
 * (PLX-1146). So after a sign-in, seen here or by the page open just before, it reads the settings
 * again until that shows, half a minute passes, or the user signs out.
 */
export function useLocalAccess({ watchSessions = true } = {}) {
  const profile = useProfile();
  const local = useShownConnection(localId);
  const connected = local?.status === "connected";
  const connectedNow = useConnectedNow(localId);
  const [on, setOn] = useState<boolean>();
  const [web, setWeb] = useState<boolean>();
  const [relay, setRelay] = useState<boolean>();
  const supportsPublishing =
    !window.parallax.web && connected && "relayPublishing" in local.capabilities;
  const [publishing, setPublishing] = useState<ReturnType<typeof relayPreferences>>();
  const [settingsError, setSettingsError] = useState<string>();
  const [savingPublication, setSavingPublication] = useState(false);
  const publishingVersion = useRef(0);
  // This computer's `hostedClient`, on a plxd that has it.
  const [hosted, setHosted] = useState<boolean>();
  // This computer's `agentWork`, on a plxd that has it.
  const [agentWork, setAgentWork] = useState<boolean>();
  // This computer's `localhostSites`, on a plxd that has it.
  const [sites, setSites] = useState<boolean>();
  // This computer's `requireApproval`, on a plxd that has it and is signed in.
  const [approval, setApproval] = useState<boolean>();
  const applySettings = useCallback(
    (settings: HostSettings) => {
      const preferences = relayPreferences(settings);
      setPublishing(preferences);
      setSettingsError(supportsPublishing && !preferences ? t("Unavailable") : undefined);
      setOn(settings.remote);
      setWeb(settings.remoteWeb);
      setRelay(settings.relay);
      setHosted(settings.hostedClient);
      setAgentWork(settings.agentWork);
      setSites(settings.localhostSites);
      setApproval(settings.requireApproval);
    },
    [supportsPublishing],
  );
  const publicationSaved = (settings: HostSettings) => {
    // The write returns a full snapshot, newer than any preceding read.
    ++publishingVersion.current;
    applySettings(settings);
  };
  const [relayHosts, setRelayHosts] = useState<RelayHost[]>();
  // The code on show, and how many devices were paired when it was made.
  const [code, setCode] = useState<RemotePairResult & { before: number }>();
  const [status, setStatus] = useState<RemoteSessionsResult>();
  // A late response from the previous connection cannot attest to the new listener.
  const generation = useRef(0);
  // Bumped to read this computer's settings again, after something else changed them.
  const [read, setRead] = useState(0);
  useEffect(() => {
    const refresh = () => setRead((n) => n + 1);
    localAccess.addEventListener("reload", refresh);
    // A fix made elsewhere, such as Turn on in the card of what's wrong (connectHealth).
    const stop = onHereChanged(refresh);
    return () => {
      localAccess.removeEventListener("reload", refresh);
      stop();
    };
  }, []);
  // Bumped to read the account's computers again, after one joined or left.
  const [listRead, setListRead] = useState(0);
  // A sign-in is turning `relay` on, some seconds after it's done: read until it shows.
  const [settling, setSettling] = useState(() => performance.now() - signedInAt < SETTLE_MS);
  const signedOut = useRef(false);
  useEffect(() => {
    if (profile === null) {
      signedOut.current = true;
      setSettling(false);
    } else if (profile && signedOut.current) {
      signedOut.current = false;
      signedInAt = performance.now();
      setRead((n) => n + 1);
      setSettling(true);
    }
  }, [profile]);
  // What a switch or button here couldn't do. One replaces the last, and trying again closes it.
  const failed = (title: string, body: string) =>
    notify({ key: "same-network", tone: "error", title, body });
  const retry = () => dismiss("same-network");
  const sessions = status?.sessions ?? [];

  const readSessions = async () => {
    if (!connectedNow) return;
    const current = generation.current;
    const answer = await window.parallax.request(localId, "remote/sessions", {});
    if (current === generation.current && "result" in answer) setStatus(answer.result);
  };
  /** `requireApproval`, which removing a device or making one read-only turns on (0116). */
  const readApproval = async () => {
    const answer = await window.parallax.request(localId, "host/settings/get", {});
    if ("result" in answer) setApproval(answer.result.requireApproval);
  };
  useEffect(() => {
    if (!connectedNow) {
      generation.current++;
      setPublishing(undefined);
      setStatus(undefined);
      setCode(undefined);
      return;
    }
    const current = generation.current;
    const version = ++publishingVersion.current;
    setSettingsError(undefined);
    const readFailed = (why: string) => {
      if (current !== generation.current || version !== publishingVersion.current) return;
      // A failed refresh on the same connection doesn't undo an acknowledged save.
      setSettingsError(why || t("Unavailable"));
    };
    void window.parallax.request(localId, "host/settings/get", {}).then(
      (answer) => {
        if (current !== generation.current || version !== publishingVersion.current) return;
        if ("error" in answer) return readFailed(answer.error.message);
        applySettings(answer.result);
      },
      (why: unknown) => readFailed(why instanceof Error ? why.message : String(why)),
    );
    if (watchSessions) void readSessions();
  }, [connectedNow, read, watchSessions, applySettings]);
  useEffect(() => {
    if (!connectedNow || !relay) return setRelayHosts(undefined);
    const current = generation.current;
    void window.parallax.relayHosts().then((hosts) => {
      if (current === generation.current && typeof hosts !== "string") setRelayHosts(hosts);
    });
  }, [connectedNow, relay, listRead]);
  useEffect(() => {
    if (!settling) return;
    if (relay) return setSettling(false);
    const timer = setInterval(() => setRead((n) => n + 1), 1500);
    const giveUp = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [settling, relay]);
  // While a code is up, a device that pairs shows up here, and the code goes, as it does once plxd
  // ends the pairing: used, locked, or expired. A bind that failed shows up too.
  const showing =
    code && sessions.length <= code.before && status?.pairing !== false ? code : undefined;
  // The relay or a paired device can disconnect without the local plxd connection changing.
  const polling = watchSessions && (on || relay || !!showing);
  // plxd learns of a sign-in or sign-out in the app only after it, and of `plx connect` without the
  // app.
  const settled = profile !== null && approval !== undefined;
  useEffect(() => {
    if (!connectedNow || !polling) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void readSessions();
      if (!settled) void readApproval();
    }, 2000);
    return () => clearInterval(timer);
  }, [connectedNow, polling, settled]);

  return {
    /** Whether `agentWork` can be set here: a connected plxd that has it, and has answered. */
    canAgentWork: connected && "agentWork" in local.capabilities && agentWork !== undefined,
    supportsPublishing,
    settingsError,
    publicationSaved,
    publishing: supportsPublishing ? publishing : undefined,
    savingPublication,
    setPublication: async (key: "relayPush" | "relayWebhooks", next: boolean) => {
      retry();
      const current = generation.current;
      setSavingPublication(true);
      const title = t("Couldn't save the setting on {{host}}", { host: t("This computer") });
      try {
        const answer = await window.parallax.request(localId, "host/settings/set", { [key]: next });
        if (current !== generation.current) return;
        if ("error" in answer) return failed(title, answer.error.message);
        publicationSaved(answer.result);
      } catch (why) {
        failed(title, why instanceof Error ? why.message : String(why));
      } finally {
        setSavingPublication(false);
      }
    },
    connectedNow,
    canMakeReadOnly: connected && "readOnlyDevices" in local.capabilities,
    on,
    web,
    relay,
    /** `hostedClient`: undefined until plxd answers, and on one that doesn't have it. */
    hosted,
    agentWork,
    /** `localhostSites`: undefined until plxd answers, and on one that doesn't have it. */
    sites,
    /**
     * `requireApproval`: undefined until plxd answers, and on one that always asks (0116). Its
     * switch is on the Parallax Connect page, for every computer at once, and on this card while
     * the app is signed out.
     */
    approval,
    status,
    sessions,
    relayHosts,
    showing,
    reload: () => {
      localAccess.dispatchEvent(new Event("reload"));
    },
    /** Reads the account's computers again. */
    refreshRelayHosts: () => setListRead((n) => n + 1),
    /** Drops a computer being removed from the list held here, ahead of the next read. */
    forgetRelayHost: (hostId: string) =>
      setRelayHosts((hosts) => hosts?.filter((h) => h.hostId !== hostId)),
    toggle: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", { remote: next });
      if ("error" in answer)
        return failed(
          next ? t("Couldn't turn pairing on") : t("Couldn't turn pairing off"),
          answer.error.message,
        );
      setOn(answer.result.remote);
      setAgentWork(answer.result.agentWork);
      setCode(undefined);
      void readSessions();
    },
    toggleAgentWork: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", {
        agentWork: next,
      });
      if ("error" in answer)
        return failed(
          next ? t("Couldn't turn agent work on") : t("Couldn't turn agent work off"),
          answer.error.message,
        );
      setAgentWork(answer.result.agentWork);
      setOn(answer.result.remote);
      void readSessions();
    },
    toggleApproval: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", {
        requireApproval: next,
      });
      if ("error" in answer)
        return failed(
          t("Couldn't save the setting on {{host}}", { host: t("This computer") }),
          answer.error.message,
        );
      setApproval(answer.result.requireApproval);
    },
    // Off, plxd ends every connection to a port here at once (0117).
    toggleSites: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", {
        localhostSites: next,
      });
      if ("error" in answer)
        return failed(
          t("Couldn't save the setting on {{host}}", { host: t("This computer") }),
          answer.error.message,
        );
      setSites(answer.result.localhostSites);
    },
    toggleWeb: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", {
        remoteWeb: next,
      });
      if ("error" in answer)
        return failed(
          next ? t("Couldn't turn Open in a browser on") : t("Couldn't turn Open in a browser off"),
          answer.error.message,
        );
      setWeb(answer.result.remoteWeb);
    },
    // Off, plxd ends every browser and guest on this computer at once (0108).
    toggleHosted: async (next: boolean) => {
      retry();
      const answer = await window.parallax.request(localId, "host/settings/set", {
        hostedClient: next,
      });
      if ("error" in answer)
        return failed(
          next
            ? t("Couldn't turn Parallax on the web on")
            : t("Couldn't turn Parallax on the web off"),
          answer.error.message,
        );
      setHosted(answer.result.hostedClient);
      void readSessions();
    },
    // On, it registers this computer under the signed-in account first: main sends the token to plxd.
    toggleRelay: async (next: boolean) => {
      retry();
      const title = next
        ? t("Couldn't turn Parallax Connect on")
        : t("Couldn't turn Parallax Connect off");
      const registered = next ? await window.parallax.registerRelay() : undefined;
      if (registered) return failed(title, registered);
      const answer = await window.parallax.request(localId, "host/settings/set", { relay: next });
      if ("error" in answer) return failed(title, answer.error.message);
      setRelay(answer.result.relay);
      void readSessions();
    },
    toggleTailscale: async (next: boolean) => {
      const answer = await window.parallax.setConnect(next);
      if (answer)
        failed(next ? t("Couldn't turn Tailscale on") : t("Couldn't turn Tailscale off"), answer);
    },
    /** Takes a computer the app can't list off the account. Resolves to why not. */
    removeRelayHost: async (hostId: string) => {
      const hosts = await window.parallax.removeRelayHost(hostId);
      if (typeof hosts === "string") return hosts;
      setRelayHosts(hosts);
      return undefined;
    },
    pair: async () => {
      retry();
      const current = generation.current;
      const answer = await window.parallax.request(localId, "remote/pair", {});
      if (current !== generation.current) return;
      if ("error" in answer) return failed(t("Couldn't make a pairing code"), answer.error.message);
      setCode({ ...answer.result, before: sessions.length });
      void readSessions();
    },
    /** The account's computers for Revoke's dialog, read here when `relay` is off. */
    accountComputers: async (): Promise<RelayHost[]> => {
      const hosts = relayHosts ?? (await window.parallax.relayHosts());
      return typeof hosts === "string" ? [] : hosts;
    },
    // A device signed in with the account loses its key on every computer this app reaches (0091),
    // and `also` cuts off a lost computer (0115).
    revoke: async (id: string, also?: RevokeAlso) => {
      retry();
      const current = generation.current;
      const answer = await (also
        ? window.parallax.revokeDevice(id, also)
        : window.parallax.revokeDevice(id));
      if (also?.computer) setListRead((n) => n + 1);
      if (current !== generation.current) return;
      if (typeof answer === "string") return failed(t("Couldn't revoke the computer"), answer);
      void readApproval();
      const { stillListed, ...status } = answer;
      setStatus(status);
      if (stillListed)
        failed(t("It's cut off, but couldn't be removed from your account"), stillListed);
    },
    // It reaches every computer this app reaches, closes the device's connections, and can't be undone.
    makeReadOnly: async (id: string) => {
      retry();
      const current = generation.current;
      const answer = await window.parallax.makeDeviceReadOnly(id);
      if (current !== generation.current) return;
      if (typeof answer === "string")
        return failed(t("Couldn't make the computer read-only"), answer);
      setStatus(answer);
      void readApproval();
    },
  };
}

export type LocalAccess = ReturnType<typeof useLocalAccess>;

export function AgentActivity({
  checked,
  disabled,
  onChange,
  needsRelay,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  needsRelay?: boolean;
}) {
  return (
    <AccessRow
      title={t("Publish agent activity")}
      description={t(
        "Send run IDs and status to the relay for phone notifications. Previews are encrypted.",
      )}
      status={needsRelay && <span className={statusLine}>{t("Needs Parallax Connect")}</span>}
    >
      <Switch
        checked={checked}
        disabled={disabled}
        label={t("Publish agent activity")}
        onChange={onChange}
      />
    </AccessRow>
  );
}

/** A line under a setting's description saying what it's doing now. */
const statusLine = "mt-1 block text-meta text-foreground";

/** Where SSH is turned on, on this computer's OS, for people. Shown with `t`. */
const SSH_SETTING: Record<string, string> = {
  darwin: msg("Remote Login in System Settings › General › Sharing"),
  win32: msg("OpenSSH Server in Windows' optional features"),
  linux: msg("the OpenSSH server (sshd)"),
};

/**
 * Sharing & access, Parallax Connect: this computer's `relay`, which registers it with
 * Parallax Relay so the phone and the account's computers reach it from anywhere (PLX-652, 0091).
 * A link to setup while signed in, otherwise Sign in or a way to turn it off. While it's
 * on, whether new devices on the account ask first (0116), whether it's connected and how many of
 * the account's computers there are, and Check connection
 * (PLX-1356), which opens a real stream back to this computer, says which part failed and what to
 * do, and copies a report with no secret in it. It runs only when asked, since each run counts
 * against the relay's streams a minute. Under it, the setup code another computer adds this one with,
 * and Parallax on the web (0108): this computer's `hostedClient` switch, with what the hosted
 * client's publisher could read, and Open in a browser from anywhere, which shows the link and QR
 * code a browser takes this computer from, while that switch and Connect are both on.
 */
export function ConnectCard({
  access,
  signedOut,
  signingIn,
  onSignIn,
  onShowCode,
  onSection,
}: {
  onSection?: (section: "parallaxConnect" | "schedules") => void;
  access: LocalAccess;
  signedOut: boolean;
  signingIn: boolean;
  onSignIn: () => void;
  /** Opens Show setup code. Absent while signed out, when there's no account to add it to. */
  onShowCode?: () => void;
}) {
  const { relay, status, relayHosts } = access;
  // plxd leaves it out where its user signed out, and then nothing gets in by itself (0116). After
  // `plx connect` it's signed in whether or not the app is.
  const approval = signedOut && !relay ? undefined : access.approval;
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<RelayCheckResult | string>();
  const [copied, copy] = useCopy();
  const [showingLink, setShowingLink] = useState(false);
  const check = async () => {
    setChecking(true);
    setResult(await window.parallax.checkRelay());
    setChecking(false);
  };
  const report = typeof result === "object" ? result : undefined;
  const linked = access.connectedNow && status?.relay?.connected;
  return (
    <section aria-label="Parallax Connect" className={`${card} mb-6`}>
      <div
        data-setting="parallax-connect"
        className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4"
      >
        <div className="flex min-w-[min(16rem,100%)] flex-1 items-start gap-3.5">
          <ParallaxMark className="mt-0.5 size-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <h2 className="text-reading font-semibold">Parallax Connect</h2>
            {/* Where there's no switch, this is what a search for it finds. */}
            <p
              data-setting={approval === undefined ? "require-approval" : undefined}
              className="mt-0.5 text-meta text-muted-foreground"
            >
              {approval === false
                ? t("Devices and computers signed in to your account reach this one by themselves.")
                : t("New devices need approval before they can access this computer.")}
              {signedOut && !relay && <> {signInSteps()}</>}
            </p>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {access.relay === undefined ? null : signedOut && !relay ? (
            <button type="button" disabled={signingIn} onClick={onSignIn} className={primaryButton}>
              {signingIn ? t("Waiting for your browser…") : t("Sign in")}
            </button>
          ) : signedOut ? (
            <Switch
              label="Parallax Connect"
              checked={!!relay}
              onChange={(next) => void access.toggleRelay(next)}
            />
          ) : onShowCode && onSection && !window.parallax.web ? (
            <button
              type="button"
              className={outlineButton}
              onClick={() => onSection("parallaxConnect")}
            >
              {t("Manage")}
            </button>
          ) : null}
        </div>
      </div>
      {relay && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/40 px-4 py-3">
          <div className="min-w-[min(14rem,100%)] flex-1">
            <span role="status" className="flex items-center gap-2 text-body">
              <StatusDot tone={linked ? "on" : status?.relay?.problem ? "error" : "off"} />
              <span>
                {!access.connectedNow
                  ? t("Not connected")
                  : linked
                    ? t("Connected")
                    : (status?.relay?.problem ?? t("Connecting…"))}
                {access.connectedNow && !!relayHosts?.length && (
                  <span className="text-muted-foreground">
                    {" "}
                    ·{" "}
                    {t("{{used}} of {{count}} computers on your account", {
                      used: relayHosts.length,
                      count: ACCOUNT_COMPUTERS,
                    })}
                  </span>
                )}
              </span>
            </span>
            {(checking || result !== undefined) && (
              <span role="status" className={statusLine}>
                {checking
                  ? t("Checking…")
                  : typeof result === "string"
                    ? result
                    : report?.failed
                      ? t("{{part}} failed. {{problem}} {{fix}}", {
                          part: t(CHECK_PARTS[report.failed]),
                          problem: report.problem,
                          fix: report.fix,
                        })
                      : t("Working. The connection took {{ms}} ms.", { ms: report?.roundTripMs })}
              </span>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {report && !checking && (
              <button
                type="button"
                className={quietButton}
                onClick={() => copy(report.diagnostics)}
              >
                {copied ? t("Copied") : t("Copy diagnostics")}
              </button>
            )}
            <button
              type="button"
              className={outlineButton}
              disabled={checking}
              title={t("Opens a real connection through Parallax Connect back to this computer.")}
              onClick={() => void check()}
            >
              <Activity aria-hidden />
              {t("Check connection")}
            </button>
          </div>
        </div>
      )}
      <div className="border-t border-border/40">
        {/* Signed in, its switch is on the Parallax Connect page, for every computer at once. That
            page isn't there while the app is signed out, and plxd can be signed in all the same,
            by `plx connect`, so then it's here. */}
        {signedOut && approval !== undefined && (
          <AccessRow
            title={t("Require approval for new devices")}
            anchor="require-approval"
            description={t(
              "A new device or computer on your account waits until you allow it. Off, it can get in without asking, with full access. Removing a device, or making one read-only, turns this on.",
            )}
          >
            <Switch
              label={t("Require approval for new devices")}
              checked={approval}
              disabled={!access.connectedNow}
              onChange={(next) => void access.toggleApproval(next)}
            />
          </AccessRow>
        )}
        {access.publishing && (
          <AgentActivity
            checked={access.publishing.relayPush}
            disabled={access.savingPublication || !access.connectedNow}
            needsRelay={!relay}
            onChange={(next) => void access.setPublication("relayPush", next)}
          />
        )}
        {(access.publishing || onSection) && (
          <AccessRow
            title={t("Webhooks")}
            description={
              access.publishing
                ? t(
                    "Accept webhooks through Parallax Connect. Offline changes reach the relay on reconnect. Queued deliveries expire after 24 hours.",
                  )
                : t("Prompts that run on a timer or a webhook, in their thread or a new one.")
            }
            status={
              access.publishing &&
              !relay && <span className={statusLine}>{t("Needs Parallax Connect")}</span>
            }
          >
            {onSection && (
              <button
                type="button"
                className={outlineButton}
                onClick={() => onSection("schedules")}
              >
                {t("Schedules")}
              </button>
            )}
            {access.publishing && (
              <Switch
                label={t("Webhooks")}
                checked={access.publishing.relayWebhooks}
                disabled={access.savingPublication || !access.connectedNow}
                onChange={(next) => void access.setPublication("relayWebhooks", next)}
              />
            )}
          </AccessRow>
        )}
        <AccessRow
          title={t("Setup code")}
          description={
            onShowCode
              ? t("Adding this computer from another one? Type this code on the other computer.")
              : t("Sign in first, then type this code on the computer adding this one.")
          }
        >
          <button
            type="button"
            disabled={!onShowCode}
            onClick={onShowCode}
            className={outlineButton}
          >
            <KeyRound aria-hidden />
            {t("Show setup code")}
          </button>
        </AccessRow>
        {access.hosted !== undefined && (
          <AccessRow
            title={t("Parallax on the web")}
            description={t(
              "Use this computer at {{site}} in a web browser, and share a thread with a guest. Whoever publishes that site could read every thread a browser opens.",
              { site: HOSTED_CLIENT_NAME },
            )}
            status={
              access.hosted &&
              !relay && (
                <span className="mt-1 block text-meta text-warning">
                  {t("Needs Parallax Connect")}
                </span>
              )
            }
          >
            <Switch
              label={t("Parallax on the web")}
              checked={access.hosted}
              onChange={(next) => void access.toggleHosted(next)}
            />
          </AccessRow>
        )}
        {access.hosted !== undefined && (
          <AccessRow
            title={t("Open in a browser from anywhere")}
            description={
              !access.hosted
                ? t("Turn on Parallax on the web first.")
                : relay
                  ? t(
                      "Shows a link and a QR code that open this computer in a browser. They hold no secret: you allow the browser here before it gets in.",
                    )
                  : // Its button is disabled until Connect is on, so the row says why.
                    t("Needs Parallax Connect")
            }
          >
            <button
              type="button"
              disabled={!access.hosted || !relay}
              onClick={() => setShowingLink(true)}
              className={outlineButton}
            >
              <QrCodeIcon aria-hidden />
              {t("Show link")}
            </button>
          </AccessRow>
        )}
      </div>
      {showingLink && <BrowserLinkDialog onClose={() => setShowingLink(false)} />}
    </section>
  );
}

/**
 * Browser link (0108), a modal dialog open while it's mounted: the link a browser takes this
 * computer from, as a QR code and as text to copy. The link holds this computer's id and no
 * secret, so the dialog says what does let the browser in: Allow here, after all six digits match.
 */
export function BrowserLinkDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [link, setLink] = useState<{ link: string } | string>();
  const [copied, copy] = useCopy();
  useEffect(() => {
    dialog.current?.showModal();
    void window.parallax.browserLink().then(setLink);
  }, []);
  return (
    <Dialog ref={dialog} width="sm" aria-labelledby={titleId} onClose={onClose}>
      <form method="dialog" className="flex flex-col gap-3 px-5 pt-4 pb-4">
        <div>
          <h2 id={titleId} className="text-reading font-semibold">
            {t("Open in a browser from anywhere")}
          </h2>
          <p className="mt-1.5 text-body text-muted-foreground">
            {t(
              "Scan this code, or open the link, in the browser you want to use. The browser then shows a 6-digit code. Allow it here only if all six digits match.",
            )}
          </p>
        </div>
        {typeof link === "string" ? (
          <p role="alert" className="text-body text-danger">
            {link}
          </p>
        ) : (
          link && (
            <>
              <QrCode
                value={link.link}
                label={t("QR code for the link")}
                className="mx-auto size-44"
              />
              <p className="rounded-md border border-border px-3 py-2 font-mono text-meta break-all select-text">
                {link.link}
              </p>
            </>
          )
        )}
        <div className="flex justify-end gap-2">
          {typeof link === "object" && (
            <button type="button" className={quietButton} onClick={() => copy(link.link)}>
              {copied ? t("Copied") : t("Copy link")}
            </button>
          )}
          <button type="submit" className={primaryButton}>
            {t("Done")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Sharing & access' SSH card: how another computer adds this one over SSH. Parallax can't see or
 * change whether SSH is on here, so it says where that is, and what Add computer does.
 */
export function SshCard() {
  const setting = SSH_SETTING[window.parallax.platform];
  const where = setting ? t(setting) : t("an SSH server");
  return (
    <section aria-label="SSH" data-setting="ssh" className={`${card} mb-10`}>
      <div className="flex items-start gap-3.5 px-4 py-4">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center text-muted-foreground [&_svg]:size-5">
          <Terminal aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-reading font-semibold">SSH</h2>
          <p className="mt-0.5 text-meta text-muted-foreground">
            {t(
              "Add this computer from another one: there, choose Add computer, then Over SSH, and enter your user and this computer's address. Parallax installs plxd here if it's missing.",
            )}
          </p>
          <p className="mt-1 text-meta text-muted-foreground">
            {t("Turn on {{where}} first.", { where })}
          </p>
        </div>
      </div>
    </section>
  );
}

function CopyAddress({ url }: { url: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border/50 py-1 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 text-meta break-all text-foreground select-text">{url}</code>
      <button type="button" className={outlineButton} onClick={() => copy(url)}>
        <Copy aria-hidden />
        {copied ? t("Copied") : t("Copy link")}
      </button>
    </div>
  );
}

/** Reading the listener's addresses must never open a new pairing window. */
function BrowserAddresses() {
  const [urls, setUrls] = useState<string[]>();
  useEffect(() => {
    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      const addresses = await window.parallax.localWebUrls().catch(() => []);
      if (request === latest) setUrls(addresses);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      latest++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, []);
  return urls?.length ? (
    urls.map((url) => <CopyAddress key={url} url={url} />)
  ) : (
    <span className={statusLine}>{urls ? t("Unavailable") : t("Loading…")}</span>
  );
}

/** The listener is shared by pairing and browsers. Web access still needs its own opt-in. */
export function NetworkAccess({
  access,
  connect,
}: {
  access: LocalAccess;
  connect: ConnectState | undefined;
}) {
  const { web, on, status } = access;
  const confirmPublish = useRef<HTMLDialogElement>(null);
  const confirmAgents = useRef<HTMLDialogElement>(null);
  const confirmTailnet = useRef<HTMLDialogElement>(null);
  const commands = t(
    "Let agents on your other computers run commands on this one, as you. Use it to hand work to this computer. Needs Parallax Connect, and turns on pairing.",
  );
  const reach = t(
    "Your devices can reach this computer on your local network. They can also reach it over the internet if you use Parallax Connect, even just for notifications or webhooks.",
  );
  return (
    <section aria-label={t("Network access")} className="mb-6">
      <div className={card}>
        <AccessRow
          title={t("Network access")}
          anchor="pair-on-this-network"
          description={reach}
          status={
            on &&
            status?.problem && (
              <span role="alert" className="mt-1 block text-meta text-danger">
                {status.problem}
              </span>
            )
          }
        >
          <Switch
            label={t("Network access") + " · " + t("Pair on this network")}
            checked={!!on}
            disabled={!access.connectedNow || on === undefined}
            onChange={(next) => {
              if (next) confirmPublish.current?.showModal();
              else void access.toggle(false);
            }}
          />
          {!on && access.connectedNow && (
            <ConfirmDialog
              ref={confirmPublish}
              title={t("Network access")}
              action={t("Enable {{title}}", { title: t("Network access") })}
              safe
              onConfirm={() => {
                confirmPublish.current?.close();
                void access.toggle(true);
              }}
            >
              {reach}
            </ConfirmDialog>
          )}
        </AccessRow>
        {web !== undefined && (
          <AccessRow
            title={t("Open in a browser on this network")}
            description={
              on && web
                ? t(
                    "Choose Pair a device for a code. Only continue if the browser's SHA-256 fingerprint matches the one below. Turning this off disconnects paired browsers.",
                  )
                : t("Use Parallax from a browser on this network")
            }
            status={
              on &&
              web &&
              access.connectedNow &&
              status?.listening &&
              status.fingerprint &&
              /^[a-f0-9]{64}$/i.test(status.fingerprint) && (
                <>
                  <span
                    aria-label={t("Certificate fingerprint")}
                    className="mt-1 block font-mono text-meta break-all text-foreground select-text"
                  >
                    {fingerprint(status.fingerprint)}
                  </span>
                  {!window.parallax.web && <BrowserAddresses />}
                </>
              )
            }
          >
            <Switch
              label={t("Open in a browser on this network")}
              checked={!!on && web}
              disabled={!access.connectedNow || !on}
              onChange={(next) => void access.toggleWeb(next)}
            />
          </AccessRow>
        )}
        {access.canAgentWork && (
          <AccessRow
            title={t("Agents can work here")}
            description={commands}
            status={
              access.agentWork &&
              !access.relay && (
                <span className="mt-1 block text-meta text-warning">
                  {t("Needs Parallax Connect")}
                </span>
              )
            }
          >
            <Switch
              label={t("Let agents on my other computers work here")}
              checked={!!access.agentWork}
              disabled={!access.connectedNow}
              onChange={(next) => {
                if (next) confirmAgents.current?.showModal();
                else void access.toggleAgentWork(false);
              }}
            />
            {!access.agentWork && access.connectedNow && (
              <ConfirmDialog
                ref={confirmAgents}
                title={t("Agents can work here")}
                action={t("Allow")}
                safe
                onConfirm={() => {
                  confirmAgents.current?.close();
                  void access.toggleAgentWork(true);
                }}
              >
                {commands}
                <span className="mt-2 block">{reach}</span>
              </ConfirmDialog>
            )}
          </AccessRow>
        )}
        {access.sites !== undefined && (
          <AccessRow
            title={t("Localhost sites")}
            description={t(
              "Let your devices open this computer's localhost sites, such as a dev server's. Read-only devices and guests never can.",
            )}
          >
            <Switch
              label={t("Let your devices open this computer's localhost sites")}
              checked={access.sites}
              disabled={!access.connectedNow}
              onChange={(next) => void access.toggleSites(next)}
            />
          </AccessRow>
        )}
        {!window.parallax.web && (
          <AccessRow
            title="Tailscale"
            description={t(
              "Give untagged devices on your Tailscale account full access to this computer without pairing.",
            )}
          >
            <Switch
              label="Tailscale"
              disabled={connect?.on === undefined}
              checked={!!connect?.on}
              onChange={(next) => {
                if (next) confirmTailnet.current?.showModal();
                else void access.toggleTailscale(false);
              }}
            />
            <ConfirmDialog
              ref={confirmTailnet}
              title="Tailscale"
              action={t("Give full access")}
              onConfirm={() => {
                confirmTailnet.current?.close();
                void access.toggleTailscale(true);
              }}
            >
              {t(
                "Give untagged devices on your Tailscale account full access to this computer without pairing.",
              )}
            </ConfirmDialog>
          </AccessRow>
        )}
      </div>
    </section>
  );
}

/**
 * Sharing & access' Devices with access, a card that opens and closes: the phones, browsers, and
 * computers paired with or signed in to this computer, counted in its heading, each with Revoke and
 * Make read-only (PLX-1364), shown with pairing off too. A browser at the hosted client is marked
 * Web browser (0108). Pair a device, in its heading, shows a
 * short one-time code while this computer advertises itself by name over mDNS, with what a paired
 * computer can do beside it. With pairing off the card itself is where a search for Pair a device lands.
 */
export function DevicesWithAccess({ access }: { access: LocalAccess }) {
  const { sessions, showing } = access;
  // The session whose Make read-only is waiting for a second click.
  const [confirming, setConfirming] = useState<string>();
  // The session Revoke asks about.
  const [revoking, setRevoking] = useState<RemoteSession>();
  const canPair = access.connectedNow && !!access.on && !!access.status?.listening;
  return (
    <CollapsibleCard
      title={t("Devices with access")}
      summary={
        sessions.length > 0 &&
        t("{{count}} devices", { count: sessions.length, defaultValue_one: "{{count}} device" })
      }
      // A code on show is never hidden.
      open={!!showing}
      action={
        <div className="flex items-center gap-2">
          <IconButton label={t("Refresh")} onClick={access.reload} disabled={!access.connectedNow}>
            <RefreshCw aria-hidden />
          </IconButton>
          {canPair && !showing && (
            <button
              type="button"
              data-setting="pair-a-device"
              onClick={() => void access.pair()}
              className={outlineButton}
            >
              <Plus aria-hidden />
              {t("Pair a device")}
            </button>
          )}
        </div>
      }
    >
      {revoking && (
        <RevokeDialog
          session={revoking}
          sessions={sessions}
          readComputers={access.accountComputers}
          onRevoke={(also) => void access.revoke(revoking.id, also)}
          onClose={() => setRevoking(undefined)}
        />
      )}
      {/* Where a search for Pair a device lands while its button isn't there. */}
      <div data-setting={canPair || showing ? undefined : "pair-a-device"}>
        {showing && (
          <AccessRow
            title={t("Pair a device")}
            description={
              <Trans values={{ name: showing.name, grants: t(GRANTS) }}>
                On the other computer, choose Add computer, then On this network, pick{" "}
                <span className="text-foreground">{"{{name}}"}</span>, and enter this code. It works
                once, for 5 minutes. {"{{grants}}"}
              </Trans>
            }
          >
            <span
              aria-label={t("Pairing code")}
              className="font-mono text-heading font-semibold tracking-widest"
            >
              {showing.code}
            </span>
            <button type="button" className={quietButton} onClick={() => void access.pair()}>
              {t("New code")}
            </button>
          </AccessRow>
        )}
        {!window.parallax.web && (
          <div className="flex flex-wrap items-center gap-2 border-border/40 px-4 py-3 not-last:border-b">
            <Laptop aria-hidden className="size-4 text-muted-foreground" />
            <span className="text-body font-medium">Parallax Desktop</span>
            <span className={`${badge} text-muted-foreground`}>{t("This device")}</span>
            <span className="ml-auto text-meta text-muted-foreground">{t("Full access")}</span>
          </div>
        )}
        {sessions.map((s) => {
          const paired = t("Paired {{date}}", { date: new Date(s.createdAt).toLocaleDateString() });
          return (
            <div
              key={s.id}
              className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-border/40 px-4 py-3 not-last:border-b"
            >
              <div className="min-w-[min(14rem,100%)] flex-1">
                <span className="flex flex-wrap items-center gap-2 text-body font-medium">
                  <span className="truncate">{s.name || t("Unnamed computer")}</span>
                  {access.connectedNow && "connected" in s && typeof s.connected === "boolean" && (
                    <span className="flex items-center gap-1.5 text-meta font-normal text-muted-foreground">
                      <StatusDot tone={s.connected ? "on" : "off"} />
                      {s.connected ? t("Connected") : t("Disconnected")}
                    </span>
                  )}
                  {isHostedSession(s) && (
                    <span className={`${badge} text-muted-foreground`}>{t("Web browser")}</span>
                  )}
                  {s.readOnly && (
                    <span className={`${badge} text-muted-foreground`}>{t("Read-only")}</span>
                  )}
                </span>
                <span className="mt-0.5 block text-meta text-muted-foreground">
                  {confirming === s.id
                    ? `${t("Make this computer read-only on all your computers? It can read threads but not change anything.")} ${t(READ_ONLY_FOR_GOOD)}`
                    : s.readOnly && isHostedSession(s)
                      ? t(HOSTED_READ_ONLY, { paired })
                      : s.readOnly
                        ? t(
                            "{{paired}}. It reads threads and can't change anything. For full access, revoke it, then pair it again or choose Start over with a new key on that device.",
                            { paired },
                          )
                        : paired}
                </span>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {confirming === s.id ? (
                  <ConfirmRemove
                    label={t("Make read-only")}
                    onRemove={() => {
                      setConfirming(undefined);
                      void access.makeReadOnly(s.id);
                    }}
                    onCancel={() => setConfirming(undefined)}
                  />
                ) : (
                  <>
                    {access.canMakeReadOnly && !s.readOnly && (
                      <button
                        type="button"
                        className={quietButton}
                        onClick={() => setConfirming(s.id)}
                      >
                        {t("Make read-only")}
                      </button>
                    )}
                    <button
                      type="button"
                      className={quietButton}
                      // A browser is no computer of the user's, so there's nothing more to cut off.
                      onClick={() =>
                        isHostedSession(s) ? void access.revoke(s.id) : setRevoking(s)
                      }
                    >
                      {t("Revoke")}
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
        {!sessions.length && !showing && (
          <p className="px-4 py-3 text-body text-muted-foreground">
            {!access.connectedNow
              ? t("Not connected")
              : !access.status
                ? t("Loading…")
                : t("No paired devices yet.")}
          </p>
        )}
      </div>
    </CollapsibleCard>
  );
}

/**
 * Add a computer on this network, a modal dialog open while it's mounted: the computers showing a
 * code, by name, or an address typed in when mDNS can't find them; then the code, and Pair.
 */
export function PairDialog({ onDone }: { onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [found, setFound] = useState<{ id: string; name: string }[] | string>();
  const [picked, setPicked] = useState<string>();
  const [typing, setTyping] = useState(false);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string>();
  const look = async () => {
    setFound(undefined);
    const answer = await window.parallax.discoverLan();
    setFound(answer);
    if (typeof answer !== "string" && answer.length === 1) setPicked(answer[0]!.id);
  };
  useEffect(() => {
    dialog.current?.showModal();
    void look();
  }, []);
  const target = typing
    ? address.trim() && { address: address.trim() }
    : picked !== undefined && { found: picked };
  const submit = async () => {
    if (!target) return;
    setPairing(true);
    const failed = await window.parallax.pairLan(target, code);
    setPairing(false);
    setError(failed);
    if (!failed) dialog.current?.close();
  };
  return (
    <Dialog ref={dialog} aria-labelledby={titleId} onClose={onDone}>
      <form
        className="flex flex-col gap-3 px-5 pt-4 pb-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <h2 id={titleId} className="text-reading font-semibold">
            {t("Add a computer on this network")}
          </h2>
          <p className="mt-1.5 text-body text-muted-foreground">
            {/* Each name is as the other computer's Sharing & access shows it. */}
            {t(
              "On the other computer, turn on {{setting}} in Settings › {{page}} and choose {{button}}. Then enter the code it shows. Pair only your own computers.",
              {
                setting: t("Network access"),
                page: t("Sharing & access"),
                button: t("Pair a device"),
              },
            )}
          </p>
        </div>
        {typing ? (
          <input
            aria-label={t("Address")}
            placeholder="192.168.1.20"
            className={`${rowField} font-mono`}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            autoFocus
          />
        ) : (
          <div
            role="radiogroup"
            aria-label={t("Computers showing a code")}
            className="flex flex-wrap gap-1.5"
          >
            {found === undefined && (
              <span className="text-body text-muted-foreground">{t("Looking for computers…")}</span>
            )}
            {typeof found === "string" && <span className="text-body text-danger">{found}</span>}
            {Array.isArray(found) && !found.length && (
              <span className="text-body text-muted-foreground">
                {t("No computer on this network is showing a code.")}{" "}
                <button type="button" className="underline" onClick={() => void look()}>
                  {t("Look again")}
                </button>
              </span>
            )}
            {Array.isArray(found) &&
              found.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={picked === f.id}
                  className={`${quietButton} border border-border aria-checked:border-accent aria-checked:text-foreground`}
                  onClick={() => setPicked(f.id)}
                >
                  {f.name}
                </button>
              ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label={t("Code", { context: "pairing code" })}
            placeholder="7KQ-4M2"
            className={`${rowField.replace("w-56", "w-32")} font-mono uppercase`}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="button" className={quietButton} onClick={() => setTyping((was) => !was)}>
            {typing ? t("Find computers instead") : t("Enter an address instead")}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={quietButton} onClick={() => dialog.current?.close()}>
            {t("Cancel")}
          </button>
          <button
            type="submit"
            className={primaryButton}
            disabled={pairing || !target || !code.trim()}
          >
            {pairing ? t("Pairing…") : t("Pair")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
