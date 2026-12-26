import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "@playwright/test";

import { otherShards } from "./shards";

// `pnpm e2e`: the built app against a fake-backend plxd (PLX-16). See app.spec.ts.
export default defineConfig({
  testDir: ".",
  // The hosted client's CSP test runs against its own build, with its own config. In CI, a shard such
  // as PLX_E2E_SHARD=2/3 leaves the other shards' files out too (PLX-1817). Playwright still finds the
  // tests by itself, so one the split doesn't know runs in every shard, not in none.
  testIgnore: ["hosted/**", ...otherShards(process.env["PLX_E2E_SHARD"] || "1/1")],
  // Outside the repo, so nothing needs ignoring.
  outputDir: path.join(tmpdir(), "parallax-e2e-results"),
  // One app and one plxd, shared by the flows in order.
  workers: 1,
  timeout: 60_000,
  // Starting plxd and a thread's worktree can take a few seconds on a cold runner.
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env["CI"],
  reporter: process.env["CI"] ? [["list"], ["github"]] : "list",
});
