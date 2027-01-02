import { ConnectPause } from "../../desktop/src/protocol/connectPause";
import type { HostList } from "./accountHosts";

/**
 * Parallax Connect's pause, as the relay last answered this phone (accountHosts.ts). While it's on,
 * the phone asks the relay nothing by itself.
 */
export const connectPause = new ConnectPause();

/** `listHosts`' reads of the account's list (accountHosts.ts), each with its token. */
export const listReads: {
  /** The one under way, whose answer everyone who asks meanwhile gets. */
  underWay?: { token: string; list: Promise<HostList | undefined> };
  /** The last one the relay refused, by `Date.now()`. It says nothing of another token. */
  refused?: { token: string; at: number };
} = {};

/**
 * The user tried again, the app woke, or its network came back: Parallax Connect is asked now,
 * whatever it last answered. A read from before that, however new, may hang on the network that's gone.
 */
export function askNow(): void {
  connectPause.end();
  listReads.refused = undefined;
  listReads.underWay = undefined;
}
