import type { LocalNetwork } from "../preload/bridge";

// Whether macOS lets Parallax use the local network (PLX-1974). macOS judges a process by the
// program responsible for it: plxd as the app's child is judged as the app, which macOS may deny
// without ever asking, and plxd under its login service is judged as itself. hosts.ts asks the
// running plxd to probe, so every result here is about plxd, never the app's own process.

/** How one `plxd dial --probe` ended: it answered, or its stderr and how long it took. */
export type Probe = { ok: true } | { ok: false; stderr: string; ms: number };

/** A denied program is refused within this long. An absent address takes seconds to give up on. */
const AT_ONCE_MS = 1_500;

/** macOS's answer to a program it blocks: "No route to host", at once. */
const refusedAtOnce = (probe: Probe) =>
  !probe.ok && /\(os error 65\)/.test(probe.stderr) && probe.ms < AT_ONCE_MS;

/** Whether `route`'s address is a private one, so it's only ever on a local network. */
export const isLocalRoute = (route: string) =>
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(route);

/** This network's router, from `route -n get default`'s output. */
export const gatewayIn = (output: string) =>
  /^\s*gateway: (\d+\.\d+\.\d+\.\d+)$/m.exec(output)?.[1];

/**
 * What a probe of a computer's same-network routes (`lan`) says. "No route to host" alone proves
 * nothing: a laptop on another network with the same address range gets it too. So a block needs
 * the same refusal, at once, from this network's own router (`router`), which is surely there.
 * Then `underService` tells the two causes apart: plxd still runs as the app's child (`service`),
 * or macOS denies plxd itself (`denied`). Anything less certain is `unknown`, which shows nothing.
 */
export function localNetworkOf(c: {
  platform: string;
  lan: Probe;
  router?: Probe;
  /** Whether plxd runs under its login service. Undefined while that isn't known. */
  underService?: boolean;
}): LocalNetwork {
  if (c.platform !== "darwin") return "unknown";
  if (c.lan.ok) return "allowed";
  if (!refusedAtOnce(c.lan) || !c.router || !refusedAtOnce(c.router)) return "unknown";
  if (c.underService === undefined) return "unknown";
  return c.underService ? "denied" : "service";
}

/** System Settings > Privacy & Security > Local Network. */
export const LOCAL_NETWORK_SETTINGS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

/** What a failed `execFile` wrote to stderr. */
export const stderrOf = (error: unknown) => {
  const { stderr } = error as { stderr?: unknown };
  return typeof stderr === "string" ? stderr : "";
};
