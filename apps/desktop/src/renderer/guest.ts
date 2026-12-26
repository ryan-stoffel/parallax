// A guest link's page (0108), the hosted client's second page: built as guest.html beside its
// index.html, and served by its Worker at `/g`. It shows one thread read-only to the browser that
// opens `/g#<hostId>.<linkId>.<secret>` first. Until Open is clicked, it only shows Open and then
// loads the transcript's code (hosted/GuestPage.tsx). The link's host id pins plxd's TLS, which runs
// in the page (RelayTls).

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import { matchLanguage, setLanguage } from "../i18n";
import type { HostedBuild } from "./hosted/builds";
import {
  askTicket,
  deriveKeys,
  dropExpired,
  guestTicket,
  GuestRefused,
  keepLink,
  keptLink,
  parseFragment,
  signIn,
  type GuestFragment,
} from "./hosted/guestLink";
import { guestBridge } from "./hosted/guestBridge";
import { GuestPage, type GuestConnector } from "./hosted/GuestPage";
import { answerOf, openStream, socketOver, wsUpgrade } from "./hosted/relay";
import { hostName, httpRequest, Refused } from "./hosted/wire";
import { languageChoice } from "./language";
import { applyTheme } from "./theme";
import "./index.css";

/** This build's relay, which vite.config.ts puts here. */
declare const __PARALLAX_HOSTED__: HostedBuild;
const build = __PARALLAX_HOSTED__;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The page's way to `link`'s thread through the relay. Nothing runs until GuestPage's Open. */
function connector(link: GuestFragment): GuestConnector {
  const { hostId, linkId } = link;
  let ready:
    | Promise<{ keys: Awaited<ReturnType<typeof deriveKeys>>; key: CryptoKeyPair }>
    | undefined;
  const prepare = () =>
    (ready ??= (async () => {
      const keys = await deriveKeys(link.secret);
      // A link that expired by the time this browser kept says so, not just that it ended, and
      // its key is deleted.
      const kept = await keptLink(linkId);
      return { keys, key: kept.key };
    })().catch((error: unknown) => {
      ready = undefined;
      throw error;
    }));
  const ticket = async () => {
    const { keys } = await prepare();
    return guestTicket(() => askTicket(build.relay, hostId, linkId, keys.pass), sleep, Date.now);
  };
  return {
    async signIn() {
      const { keys, key } = await prepare();
      const post = async (path: string, headers: Record<string, string>, body: object) => {
        const request = httpRequest("POST", path, hostName(hostId), headers, body);
        return answerOf(await openStream(build, hostId, await ticket(), request));
      };
      const signed = await signIn(post, key, hostId, keys.hostKey);
      await keepLink(linkId, { key, expiresAt: signed.expiresAt });
      return signed;
    },
    forget: () => dropExpired(Date.now()),
    async socket() {
      const { key } = await prepare();
      const issued = await ticket();
      const { nonce, upgrade } = await wsUpgrade(hostId, key);
      try {
        return await socketOver(await openStream(build, hostId, issued, upgrade), nonce);
      } catch (error) {
        // plxd refuses a link that ended, or a key it isn't bound to, with 401.
        if (error instanceof Refused && error.status === 401)
          throw new GuestRefused({ kind: "ended" });
        throw error;
      }
    },
  };
}

async function start(): Promise<void> {
  applyTheme();
  const choice = languageChoice.get();
  i18next.use(initReactI18next);
  await setLanguage(choice === "system" ? matchLanguage([navigator.language]) : choice);
  // The transcript the page borrows from the app reads the bridge, which a guest page lacks.
  window.parallax = guestBridge();
  const link = parseFragment(location.hash);
  const unused: GuestConnector = {
    signIn: () => Promise.reject(new GuestRefused({ kind: "failed" })),
    socket: () => Promise.reject(new GuestRefused({ kind: "failed" })),
    forget: () => Promise.resolve(),
  };
  createRoot(document.getElementById("root")!).render(
    createElement(GuestPage, { link: !!link, connector: link ? connector(link) : unused }),
  );
}

// 0108: the page refuses to run inside a frame, as hosted.ts does.
if (window.top === window.self) void start();
else document.documentElement.replaceChildren();
