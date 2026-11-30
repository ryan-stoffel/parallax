// Fails `npm run check` when wasm.d.ts no longer matches what wasm-bindgen wrote to pkg/: each
// assignment needs the declared side to be what the built module has. Needs pkg/ built first.

import type * as Built from "../pkg/parallax_browser_tls.js";
import type * as Declared from "#wasm";

export const client: (built: Built.TlsClient) => Declared.TlsClient = (built) => built;
export const toHost: typeof Declared.TlsClient.toHost = null! as typeof Built.TlsClient.toHost;
export const toFingerprint: typeof Declared.TlsClient.toFingerprint =
  null! as typeof Built.TlsClient.toFingerprint;
export const init: typeof Declared.default = null! as typeof Built.default;
