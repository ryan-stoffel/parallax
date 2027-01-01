import { ConnectPause } from "../../desktop/src/protocol/connectPause";

/**
 * Parallax Connect's pause, as the relay last answered this phone (accountHosts.ts). While it's on,
 * the phone asks the relay nothing by itself.
 */
export const connectPause = new ConnectPause();
