import { t } from "i18next";
import { useEffect, useRef, useState } from "react";

import { isLoopback, type LocalhostState } from "../preload/bridge";
import type { PortListResult } from "../protocol/generated/protocol";
import { useConnectedNow, useShownConnection } from "./ConnectionStatus";
import { locale } from "./locale";
import { clockOptions } from "./prefs";
import { Public } from "./symbols";
import { EmptyState, GroupHeading } from "./ui";

// The side panel browser's part of another computer's localhost sites (PLX-1993, 0117). Main carries
// their bytes (localhost.ts), and plxd there says which servers run in the thread's folder.

/** The computer a panel's thread runs on, when it's another one. */
export interface Remote {
  hostId: string;
  name: string;
  /** The thread's folder there, whose servers a new tab lists. */
  folder?: string;
}

/** Whether `url` is a localhost page, which a thread on another computer opens from there. */
export const isLocalSite = (url: string) => isLoopback(URL.parse(url)?.hostname ?? "");

const DAY_MS = 24 * 60 * 60_000;

const clock = (at: number) => new Date(at).toLocaleTimeString(locale(), clockOptions());

/** Why a localhost page of `name`'s doesn't open, and what to do about it. */
export function siteProblem(state: Exclude<LocalhostState, "open">, name: string, url?: string) {
  const site = url ? URL.parse(url)?.host : undefined;
  switch (state) {
    case "closed":
      return {
        title: t("Nothing answers at {{site}}", { site }),
        hint: t("Start the server on {{name}}, then reload.", { name }),
      };
    case "offline":
      return {
        title: t("{{name}} isn't connected", { name }),
        hint: t("Its localhost sites open once it is."),
      };
    case "off":
      return {
        title: t("Localhost sites are off on {{name}}", { name }),
        hint: t("Turn them on in its Settings › Sharing & access."),
      };
    case "limit":
      return {
        title: t("Localhost sites on {{name}} reached today's limit", { name }),
        hint: t(
          "They can use half of its daily Parallax Connect traffic. They open again at {{time}}, and still work over the LAN.",
          // The day there starts at 00:00 UTC.
          { time: clock(Math.ceil(Date.now() / DAY_MS) * DAY_MS) },
        ),
      };
    case "full":
      return {
        title: t("Too many connections to {{name}} are open", { name }),
        hint: t("Close a tab that shows one of its localhost sites, then reload."),
      };
    case "old":
      return {
        title: t("{{name}} needs an update", { name }),
        hint: t("Its Parallax can't open localhost sites on your other computers yet."),
      };
    case "readOnly":
      return {
        title: t("This computer is read-only on {{name}}", { name }),
        hint: t("Its localhost sites need full control."),
      };
    case "refused":
      return {
        title: t("Parallax doesn't open {{site}}", { site }),
        hint: t("Ports below 1024 and Parallax's own stay closed to other computers."),
      };
  }
}

/** Calls `onBack` when computer `hostId` connects again, for a page that waits for it. */
export function WhenBack({ hostId, onBack }: { hostId: string; onBack: () => void }) {
  const connected = useConnectedNow(hostId);
  const was = useRef(connected);
  useEffect(() => {
    if (connected && !was.current) onBack();
    was.current = connected;
  }, [connected]);
  return null;
}

/** The port of an http or https `url`. */
export function portOf(url: string): number {
  const { port, protocol } = URL.parse(url) ?? {};
  return Number(port) || (protocol === "https:" ? 443 : 80);
}

/** How often a new tab looks again for servers, while it shows. */
const LOOK_MS = 3000;

/**
 * A new tab in a thread on another computer: the servers running in the thread's folder there, each
 * a click from opening. `watching` says whether the tab shows, since plxd looks only when asked.
 */
export function RemoteSites({
  remote,
  watching,
  onOpen,
}: {
  remote: Remote;
  watching: boolean;
  onOpen: (url: string) => void;
}) {
  const { hostId, name, folder } = remote;
  const connection = useShownConnection(hostId);
  const connected = useConnectedNow(hostId);
  const supported =
    connection?.status === "connected" ? "localhostSites" in connection.capabilities : undefined;
  const [found, setFound] = useState<PortListResult | "readOnly" | "limit">();
  useEffect(() => {
    if (!watching || !connected || !supported || !folder) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      if (!document.hidden) {
        const answer = await window.parallax.request(hostId, "port/list", { folder });
        if (over) return;
        if ("result" in answer) setFound(answer.result);
        else if (answer.error.data?.kind === "readOnly") return setFound("readOnly");
        // Every ask counts too, so none until the tab or the connection is a new one.
        else if (answer.error.data?.kind === "localhostSitesLimit") return setFound("limit");
      }
      timer = setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [hostId, folder, watching, connected, supported]);

  const problem =
    connection && connection.status !== "connected"
      ? "offline"
      : supported === false
        ? "old"
        : typeof found === "string"
          ? found
          : found?.on === false && "off";
  const empty = (title: string, body: string) => (
    <EmptyState
      icon={<Public aria-hidden />}
      title={title}
      body={body}
      className="flex-1 justify-center pb-16"
    />
  );
  if (problem) {
    const { title, hint } = siteProblem(problem, name);
    return empty(title, hint);
  }
  if (!connection || (folder && !found)) return null;
  const ports = typeof found === "object" ? found.ports : [];
  if (!ports.length)
    return empty(
      folder ? t("No servers running in this thread") : t("Localhost sites"),
      t("Type an address, such as localhost:5173, to open it from {{name}}.", { name }),
    );
  return (
    <section aria-labelledby="remote-sites" className="mx-auto w-full max-w-96 px-4 pt-10">
      <GroupHeading>
        <span id="remote-sites">{t("Running on {{name}}", { name })}</span>
      </GroupHeading>
      <ul>
        {ports.map(({ port, process }) => {
          const url = `http://localhost:${port}/`;
          return (
            <li key={port}>
              <button
                type="button"
                onClick={() => onOpen(url)}
                className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-body hover:bg-hover"
              >
                <Public aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">localhost:{port}</span>
                <span className="truncate text-meta text-faint-foreground">{process}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
