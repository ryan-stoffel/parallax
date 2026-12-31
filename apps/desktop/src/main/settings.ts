import { t } from "i18next";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { HostInput, SshHost } from "../preload/bridge";
import { checkAccounts, type SavedAccount } from "./accountHosts";
import { isDeviceIcon, type SavedDevice } from "./connect";

/** `settings.json` in the app's userData folder. Only the main process reads or writes it (0022). */
export type Settings = {
  hosts: SshHost[];
  /**
   * The ssh program, if not `ssh` on PATH (0023). Set by hand in the file: the renderer can't
   * write it, so it can't choose which program the app runs.
   */
  ssh?: string;
  /** This computer's name in Parallax, when the user renamed it. */
  localName?: string;
  /** The Parallax Connect devices found so far (0056), oldest first. */
  devices?: SavedDevice[];
  /** The computers paired on the LAN (PLX-641), oldest first. */
  lan?: SavedLan[];
  /** The other computers on the signed-in account (0091), as Parallax Relay last listed them. */
  accounts?: SavedAccount[];
  /**
   * The key and account that joined the relay, so not being listed means removed (PLX-1312), and
   * whether this computer's plxd knows that the user signed out since (0116).
   */
  joinedRelay?: { hostId: string; user: string; signedOut?: true };
  /**
   * The devices that joined by themselves (0116) and the user closed what told of them, by key, and
   * such computers, as `account:<relay id>`, and those of both that each host had at this app's first
   * look, by its relay id, so each is news once.
   */
  joined?: { hosts: Record<string, string[]>; told: string[] };
  /** The ssh destination Open in uses for a host, by host id, when the user set one (PLX-1343). */
  sshDestinations?: Record<string, string>;
};

/**
 * A computer paired on the LAN as `settings.json` keeps it: its certificate fingerprint, which
 * `plxd dial --remote` pins, its name, and its routes, tried in order.
 */
export type SavedLan = { fingerprint: string; name: string; routes: string[] };

/** A route `plxd dial` takes: an IP or host name, with a port or not. Never starts with `-`. */
export const isRoute = (value: unknown): value is string =>
  typeof value === "string" && /^[\w[][\w.:[\]%-]{0,252}$/.test(value);

/**
 * Reads the settings. A missing file is empty settings. Throws when the file can't be read, isn't
 * JSON, or holds anything this can't use as is, such as a host that fails `checkHost`, so a save
 * never overwrites what the user wrote. Keys it doesn't know are kept, and saved back.
 */
export function readSettings(file: string): Settings {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { hosts: [] };
    throw error;
  }
  const raw = JSON.parse(text) as unknown;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(t("it isn't a JSON object"));
  }
  const {
    hosts = [],
    ssh,
    localName,
    devices = [],
    lan = [],
    accounts = [],
    joined,
    sshDestinations = {},
  } = raw as Record<string, unknown>;
  if (!Array.isArray(hosts)) throw new Error(t("`hosts` isn't a list"));
  if (ssh !== undefined && typeof ssh !== "string") throw new Error(t("`ssh` isn't a string"));
  if (localName !== undefined && typeof localName !== "string")
    throw new Error(t("`localName` isn't a string"));
  const ids = new Set(["local"]);
  for (const entry of hosts as unknown[]) {
    const { id, name, destination, plxdInstalled } = (entry ?? {}) as Record<string, unknown>;
    const where = t("host {{entry}}", { entry: JSON.stringify(entry) });
    if (typeof id !== "string" || !id || ids.has(id))
      throw new Error(t("{{where}} has a bad id", { where }));
    ids.add(id);
    if (typeof name !== "string" || typeof destination !== "string") {
      throw new Error(t("{{where}} needs a name and a destination", { where }));
    }
    const checked = checkHost({ name, destination });
    if (typeof checked === "string") throw new Error(`${where}: ${checked}`);
    if (checked.destination !== destination)
      throw new Error(t("{{where}} has spaces around it", { where }));
    if (plxdInstalled !== undefined && plxdInstalled !== true)
      throw new Error(t("{{where}} has a bad plxdInstalled", { where }));
  }
  if (!Array.isArray(devices)) throw new Error(t("`devices` isn't a list"));
  for (const entry of devices as unknown[]) {
    const { id, hostName, ip, os, name, icon, off, removed } = (entry ?? {}) as Record<
      string,
      unknown
    >;
    const fields = [id, hostName, ip, os];
    if (!fields.every((f) => typeof f === "string" && f) || ids.has(`tailnet:${String(id)}`))
      throw new Error(
        t("device {{entry}} needs an id, host name, ip, and os", { entry: JSON.stringify(entry) }),
      );
    ids.add(`tailnet:${String(id)}`);
    if (
      (name !== undefined && typeof name !== "string") ||
      (icon !== undefined && !isDeviceIcon(icon))
    )
      throw new Error(
        t("device {{entry}} has a bad name or icon", { entry: JSON.stringify(entry) }),
      );
    if ((off !== undefined && off !== true) || (removed !== undefined && removed !== true))
      throw new Error(
        t("device {{entry}} has a bad off or removed", { entry: JSON.stringify(entry) }),
      );
  }
  if (!Array.isArray(lan)) throw new Error(t("`lan` isn't a list"));
  for (const entry of lan as unknown[]) {
    const { fingerprint, name, routes } = (entry ?? {}) as Record<string, unknown>;
    const id = `lan:${String(fingerprint)}`;
    if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint) || ids.has(id))
      throw new Error(
        t("LAN computer {{entry}} has a bad fingerprint", { entry: JSON.stringify(entry) }),
      );
    ids.add(id);
    if (
      typeof name !== "string" ||
      !Array.isArray(routes) ||
      !routes.length ||
      !routes.every(isRoute)
    )
      throw new Error(
        t("LAN computer {{entry}} needs a name and routes", { entry: JSON.stringify(entry) }),
      );
  }
  checkAccounts(accounts, ids);
  if (typeof sshDestinations !== "object" || sshDestinations === null)
    throw new Error(t("`sshDestinations` isn't an object"));
  for (const [id, destination] of Object.entries(sshDestinations)) {
    const checked =
      typeof destination === "string" ? checkHost({ name: "", destination }) : t("not a string");
    if (typeof checked === "string") throw new Error(`\`sshDestinations\` ${id}: ${checked}`);
  }
  // Only what this app already told of, so one that isn't right starts over.
  const { hosts: looked, told } = (joined ?? {}) as Record<string, unknown>;
  const names = (list: unknown) => Array.isArray(list) && list.every((s) => typeof s === "string");
  const byHost = typeof looked === "object" && looked !== null && !Array.isArray(looked);
  const kept = byHost && Object.values(looked).every(names) && names(told) ? joined : undefined;
  return { ...raw, hosts, joined: kept } as Settings;
}

/** Writes the settings whole, through a temporary file, so a crash never leaves half a file. */
export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(temporary, file);
}

/**
 * Checks a host as the user typed it. Resolves to it trimmed, with the destination as the name
 * when there's none, or to an error for people. A destination may not start with `-` or contain
 * whitespace or control characters (0007), or the shell metacharacters OpenSSH 9.6 refuses in a
 * user or host name (CVE-2023-51385), since a `%h` or `%r` in the user's ssh config could reach
 * a shell.
 */
export function checkHost({ name, destination }: HostInput): HostInput | string {
  const trimmed = destination.trim();
  if (!trimmed) return t("Enter an ssh destination, such as mac-mini or me@192.168.1.20.");
  if (trimmed.startsWith("-") || /[\s\p{Cc}'`"$\\;&<>|(){}]/u.test(trimmed)) {
    return t(
      "An ssh destination can't start with “-”, or contain spaces, quotes, or characters such as $ ; & | < > ( ) { } \\.",
    );
  }
  const label = name.replace(/\p{Cc}/gu, "").trim();
  return { name: label || trimmed, destination: trimmed };
}
