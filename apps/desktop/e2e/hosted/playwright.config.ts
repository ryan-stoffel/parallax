import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "@playwright/test";

// `pnpm e2e:hosted`: the hosted browser client's build against its own CSP (PLX-1657). It needs
// `pnpm build:hosted staging` and a fake-backend plxd at PLXD_PATH. See csp.spec.ts.
export default defineConfig({
  testDir: ".",
  outputDir: path.join(tmpdir(), "parallax-e2e-hosted-results"),
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env["CI"],
  reporter: process.env["CI"] ? [["list"], ["github"]] : "list",
});
