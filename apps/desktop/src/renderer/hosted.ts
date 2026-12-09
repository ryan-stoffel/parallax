// The hosted browser client's entry (0108), served from app.parallax.codes (or its staging Worker)
// as hosted.html. It reaches one computer through Parallax Relay, with plxd's TLS pinned to the
// computer's host id running in the page (RelayTls), and then runs the app on webBridge.ts over that
// computer's `/ws`. Unlike web.html, which plxd serves itself, it offers no LAN pairing form. The
// app shows one computer at a time: opening another of the user's computers loads the page anew.
// Sign out, in the app's Profile menu, deletes everything the page keeps in the browser, and the
// browser's other tabs that show the app leave with it (PLX-1674).

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import { matchLanguage, msg, setLanguage } from "../i18n";
import { Boot, type Action, type Screen } from "./hosted/Boot";
import type { HostedBuild } from "./hosted/builds";
import type { AccessState } from "../protocol/generated/protocol";
import {
  computersOf,
  openComputer,
  reach,
  relayProblem,
  withApprovedHosts,
  type Reached,
} from "./hosted/flow";
import { authorizeUrl, finishSignIn } from "./hosted/oauth";
import { listHosts, openSocket, post } from "./hosted/relay";
import { Refused } from "./hosted/wire";
import { finishSignOut, followSignOut, signOut } from "./hosted/signOut";
import { clear, load, save } from "./hosted/store";
import { languageChoice } from "./language";
import { applyTheme } from "./theme";
import { deviceLabel, webBridge, WebHost } from "./webBridge";
import "./index.css";

/** This build's relay, Clerk instance, and OAuth client id, which vite.config.ts puts here. */
declare const __PARALLAX_HOSTED__: HostedBuild;
const build = __PARALLAX_HOSTED__;

/** What Sign out empties. */
const browser = { clear, local: localStorage, session: sessionStorage };

/** Drops every later write to `localStorage`, such as the app's on `beforeunload`. */
function quiet(): void {
  const mark = Storage.prototype.setItem.bind(sessionStorage);
  Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
    if (this === sessionStorage) mark(key, value);
  };
}

async function start(): Promise<void> {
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
      message: msg("Parallax couldn't finish signing this browser out."),
    });
    return location.reload();
  }
  const reached = await reach({
    build,
    url: new URL(location.href),
    load,
    save,
    show,
    navigate: (url) => location.assign(url),
    replaceUrl: (path) => history.replaceState(null, "", path),
    authorizeUrl: (connect) => authorizeUrl(build, connect),
    finishSignIn: (callback) => finishSignIn(build, callback),
    listHosts: (token) => listHosts(build, token),
    post: (token, hostId) => (path, headers, body) =>
      post(build, token, hostId, path, headers, body),
    label: deviceLabel(),
    now: Date.now,
  });
  if (!reached) return;
  root.unmount();
  boot.remove();
  await runApp(reached);
}

/**
 * The app, on `reached`'s computer. A socket that can't open because the account's token ended or
 * plxd forgot the session drops what failed and reloads, which signs in again.
 */
async function runApp({ hostId, name, session }: Reached): Promise<void> {
  const host = new WebHost(
    async () => {
      const kept = await load();
      const token = kept.token;
      if (!token || token.expiresAt <= Date.now()) return { error: "revoked" };
      try {
        return await openSocket(build, token.token, hostId, session, kept.key);
      } catch (error) {
        if (!(error instanceof Refused))
          return { error: i18next.t(msg("Couldn't reach that computer.")) };
        const { status } = error;
        if (status !== 401) return { error: i18next.t(relayProblem(status), { status }) };
        // The relay refused the token, or plxd the session: whichever it was signs in again.
        if (error.by === "relay") delete kept.token;
        else {
          const { approvedHosts } = kept.hosts[hostId] ?? {};
          kept.hosts[hostId] = { name, ...(approvedHosts && { approvedHosts }) };
        }
        await save(kept);
        return { error: "revoked" };
      }
    },
    async () => location.assign("/"),
  );
  // Sign out's page leaves the tab's history, so Back doesn't bring the signed-in page again.
  const leave = {
    close: () => host.close(),
    quiet,
    replace: (path: string) => location.replace(path),
  };
  host.stateListeners.add((_, state) => {
    if (state.status === "connected") void keepApprovedHosts(host, hostId);
  });
  window.parallax = {
    ...webBridge(host, name),
    async computers() {
      const kept = await load();
      const token = kept.token;
      if (!token || token.expiresAt <= Date.now())
        return i18next.t(msg("Sign in again to see your other computers."));
      try {
        return computersOf(kept, hostId, await listHosts(build, token.token), Date.now());
      } catch {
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
    signOut: () => signOut({ ...browser, ...leave }),
  };
  followSignOut(window, { session: sessionStorage, ...leave });
  void host.connect();
  // Wakes a socket a sleeping phone or tab may have lost.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") host.heartbeat();
  });
  await import("./main");
  // main.tsx keys the title bar's drag and window-button room off the platform; a page has neither.
  document.documentElement.dataset["platform"] = "web";
}

/** Keeps `hostId`'s lists as it answers them now, which name the further computers (0108). */
async function keepApprovedHosts(host: WebHost, hostId: string): Promise<void> {
  const answer = await host.request("access/get", {});
  if ("error" in answer) return;
  const kept = await load();
  if (withApprovedHosts(kept, hostId, answer.result as AccessState)) await save(kept);
}

// 0108: the page refuses to run inside a frame. The Worker's `frame-ancestors 'none'` stops one
// first, but a meta tag can't say that, so this covers the page served without its headers.
if (window.top === window.self) void start();
else document.documentElement.replaceChildren();
