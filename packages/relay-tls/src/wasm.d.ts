// The types of `#wasm`, the module wasm-bindgen writes to pkg/ (scripts/build.mjs), so code that
// imports RelayTls type-checks before pkg/ is built, as the desktop app's checks do (PLX-1619).
// wasm.check.ts fails `npm run check` when this falls out of step with what wasm-bindgen wrote.

export class TlsClient {
  private constructor();
  free(): void;
  close(): void;
  feed(bytes: Uint8Array): void;
  read(): Uint8Array;
  take(): Uint8Array;
  static toFingerprint(fingerprint: string, first: Uint8Array): TlsClient;
  static toHost(host_id: string, first: Uint8Array): TlsClient;
  write(bytes: Uint8Array): void;
  readonly alpn: string | undefined;
  readonly earlyAccepted: boolean;
  readonly handshaking: boolean;
  readonly peerClosed: boolean;
  readonly resumed: boolean;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export default function init(
  module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>,
): Promise<unknown>;
