// The hosted browser client's entry (0108), served from app.parallax.codes (or its staging Worker)
// as hosted.html. It reaches one computer through Parallax Relay, with plxd's TLS pinned to the
// computer's host id running in the page (RelayTls), and then runs the app on webBridge.ts over that
// computer's `/ws`. Unlike web.html, which plxd serves itself, it offers no LAN pairing form. The
// app shows one computer at a time: opening another of the user's computers loads the page anew.
// Sign out, in the app's Profile menu, deletes everything the page keeps in the browser, and the
// browser's other tabs of this page leave with it (PLX-1674).

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import { matchLanguage, msg, setLanguage } from "../i18n";
import { Boot, type Action, type Screen } from "./hosted/Boot";
import type { HostedBuild } from "./hosted/builds";
import { ConnectPause } from "../protocol/connectPause";
import type { AccessState } from "../protocol/generated/protocol";
import {
  computersOf,
  keyAt,
  linkedHost,
  openComputer,
  reach,
  relayProblem,
  withApprovedHosts,
  type Again,
  type FlowEnv,
  type Reached,
} from "./hosted/flow";
import { authorizeUrl, finishSignIn } from "./hosted/oauth";
import { Paused } from "./hosted/paused";
import { listHosts, openSocket, post } from "./hosted/relay";
import { Refused } from "./hosted/wire";
import { CHANNEL, finishSignOut, followSignOut, signOut, type LeaveEnv } from "./hosted/signOut";
import { change as changeKept, clear, load as loadKept, type Kept } from "./hosted/store";
import { languageChoice } from "./language";
import { PAUSED } from "./relayCap";
import { applyTheme } from "./theme";
import { deviceLabel, webBridge, WebHost } from "./webBridge";
import "./index.css";

/** This build's relay, Clerk instance, and OAuth client id, which vite.config.ts puts here. */
declare const __PARALLAX_HOSTED__: HostedBuild;
const build = __PARALLAX_HOSTED__;

/** What Sign out empties. */
const browser = { clear, local: localStorage, session: sessionStorage };

/** Whether this page is leaving, signed out. */
let left = false;
const never = new Promise<never>(() => {});

/** The store's `load`. A page that leaves reads nothing more, and what waits on it stops there. */
const load = async (): Promise<Kept> => {
  if (left) return never;
  const kept = await loadKept();
  return left ? never : kept;
};

/** The store's `change`. A page that leaves saves nothing more, and what waits on it stops there. */
const change = async (edit: (kept: Kept) => void): Promise<Kept> => {
  if (left) return never;
  const kept = await changeKept(edit);
  return left ? never : kept;
};

/**
 * For a page about to unload, signed out, and never to be used again: it reads and saves nothing
 * more, and drops every later write to `localStorage`, such as the app's on `beforeunload`.
 * Nothing undoes it but the load that follows.
 */
function quiet(): void {
  left = true;
  const mark = Storage.prototype.setItem.bind(sessionStorage);
  Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
    if (this === sessionStorage) mark(key, value);
  };
}

/** The page's way out. `close` ends the app's connection once `runApp` made one. */
const leave: LeaveEnv = {
  session: sessionStorage,
  close: () => {},
  quiet,
  // The new page takes this one's place, so Back doesn't bring the signed-in page again.
  replace: (path: string) => location.replace(path),
};

async function start(): Promise<void> {
  // Before any sign-in screen, so a tab that is still signing in leaves too.
  const tabs = new BroadcastChannel(CHANNEL);
  followSignOut(tabs, leave);
  // Before anything reads what the browser keeps.
  const signedOut = await finishSignOut(browser).then(
    () => true,
    () => false,
  );
  applyTheme();
  const choice = languageChoice.get();
  i18next.use(initReactI18next);
  await setLanguage(choice === "system" ? matchLanguage([navigator.language]) : choice);
  const boot = document.getElementById("boot")!;
  const root = createRoot(boot);
  const show = (screen: Screen) =>
    new Promise<Action>((resolve) => root.render(createElement(Boot, { screen, act: resolve })));
  if (!signedOut) {
    // What the browser keeps is still there, so the page doesn't go on to use it.
    await show({
      kind: "failed",
      title: msg("Couldn't sign out"),
      message: msg("Parallax couldn't finish signing this browser out."),
    });
    return location.reload();
  }
  const env: FlowEnv = {
    build,
    url: new URL(location.href),
    load,
    change,
    show,
    navigate: (url) => location.assign(url),
    replaceUrl: (path) => history.replaceState(null, "", path),
    // A link opened in this tab since the failure is the one to follow. Steps that can't run, as when
    // the browser's storage can't be read, load the page anew.
    retry: (again) =>
      linkedHost(location.hash) === undefined
        ? void run(again).catch(() => location.assign("/"))
        : location.reload(),
    authorizeUrl: (connect) => authorizeUrl(build, connect),
    finishSignIn: (callback) => finishSignIn(build, callback),
    listHosts: (token) => listHosts(build, token),
    post: (token, hostId) => (path, headers, body) =>
      post(build, token, hostId, path, headers, body),
    label: deviceLabel(),
    now: Date.now,
  };
  // The app's code loads only after a computer is reached, so a try again still runs without it.
  const run = async (again?: Again): Promise<void> => {
    const reached = await reach(env, again);
    if (!reached) return;
    root.unmount();
    boot.remove();
    await runApp(reached, tabs);
  };
  await run();
}

/**
 * The app, on `reached`'s computer, which tells `tabs` when it signs out. A socket that can't open
 * because the account's token ended or plxd forgot the session drops what failed and reloads,
 * which signs in again.
 */
async function runApp({ hostId, name, session }: Reached, tabs: BroadcastChannel): Promise<void> {
  // While it's on, the connection's own retries leave the relay alone.
  const pause = new ConnectPause();
  const host = new WebHost(
    async () => {
      const kept = await load();
      const token = kept.token;
      if (!token || token.expiresAt <= Date.now()) return { error: "revoked" };
      if (pause.on) return { error: i18next.t(PAUSED) };
      try {
        return await openSocket(build, token.token, hostId, session, keyAt(kept, hostId));
      } catch (error) {
        if (error instanceof Paused) {
          pause.heard();
          return { error: i18next.t(PAUSED) };
        }
        if (!(error instanceof Refused))
          return { error: i18next.t(msg("Couldn't reach that computer.")) };
        const { status } = error;
        if (status !== 401) return { error: i18next.t(relayProblem(status), { status }) };
        // The relay refused the token, or plxd the session: whichever it was signs in again, unless
        // another tab has a new one already.
        await change((now) => {
          const computer = now.hosts[hostId];
          if (error.by === "relay") {
            if (now.token?.token === token.token) delete now.token;
          } else if (computer?.session === session) delete computer.session;
        });
        return { error: "revoked" };
      }
    },
    async () => location.assign("/"),
  );
  leave.close = () => host.close();
  host.stateListeners.add((_, state) => {
    if (state.status === "connected") void keepApprovedHosts(host, hostId);
  });
  window.parallax = {
    ...webBridge(host, name),
    // The user asked, so the relay is tried now too.
    retry: async () => {
      pause.end();
      host.retry();
    },
    async computers() {
      const kept = await load();
      const token = kept.token;
      if (!token || token.expiresAt <= Date.now())
        return i18next.t(msg("Sign in again to see your other computers."));
      try {
        return computersOf(kept, hostId, await listHosts(build, token.token), Date.now());
      } catch (error) {
        if (error instanceof Paused) return i18next.t(PAUSED);
        return i18next.t(msg("Couldn't list your computers."));
      }
    },
    openComputer: (id) =>
      openComputer(
        {
          load,
          reload: (path) => {
            history.replaceState(null, "", path);
            location.reload();
          },
          navigate: (url) => location.assign(url),
          authorizeUrl: (connect) => authorizeUrl(build, connect),
          now: Date.now,
        },
        id,
      ),
    signOut: () => signOut({ ...browser, ...leave, tell: () => tabs.postMessage("signOut") }),
  };
  void host.connect();
  // Wakes a socket a sleeping phone or tab may have lost.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") host.heartbeat();
  });
  // A network that comes back may have left it dead without an error, or waiting to retry (0007).
  window.addEventListener("online", () => {
    pause.end();
    host.heartbeat();
    host.retry();
  });
  await import("./main");
  // main.tsx keys the title bar's drag and window-button room off the platform; a page has neither.
  document.documentElement.dataset["platform"] = "web";
}

/** Keeps `hostId`'s lists as it answers them now, which name the further computers (0108). */
async function keepApprovedHosts(host: WebHost, hostId: string): Promise<void> {
  const answer = await host.request("access/get", {});
  if ("error" in answer) return;
  await change((kept) => withApprovedHosts(kept, hostId, answer.result as AccessState));
}

// 0108: the page refuses to run inside a frame. The Worker's `frame-ancestors 'none'` stops one
// first, but a meta tag can't say that, so this covers the page served without its headers.
if (window.top === window.self) void start();
else document.documentElement.replaceChildren();
