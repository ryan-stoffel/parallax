import { tmpdir } from "node:os";
import path from "node:path";

import { defineConfig } from "@playwright/test";

import { shardFiles } from "./shards";

// `pnpm e2e`: the built app against a fake-backend plxd (PLX-16). See app.spec.ts.
export default defineConfig({
  testDir: ".",
  // Every spec in this folder, or in CI those of one shard, such as PLX_E2E_SHARD=2/4 (PLX-1817).
  testMatch: shardFiles(process.env["PLX_E2E_SHARD"] || "1/1"),
  // The hosted client's CSP test runs against its own build, with its own config.
  testIgnore: "hosted/**",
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
