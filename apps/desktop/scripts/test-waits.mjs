// Another of Vitest's setup files, in CI only (vite.config.ts): `vi.waitFor` gives up after 5 s
// instead of 1, for which Vitest has no setting. That's still under a test's own limit, so a wait
// that fails says what it waited for (PLX-1883).
import { vi } from "vite-plus/test";

const { waitFor } = vi;
vi.waitFor = (callback, options) => {
  const given = typeof options === "number" ? { timeout: options } : options;
  return waitFor(callback, { ...given, timeout: Math.max(5_000, given?.timeout ?? 0) });
};
