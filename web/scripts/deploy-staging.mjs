#!/usr/bin/env node
// Deploys the hosted client to staging (PLX-1621): the Worker `parallax-web-staging`, and nothing
// else.
//
//     corepack pnpm deploy:staging
//
// It takes no arguments and passes none to wrangler, and wrangler and the build get only a short
// list of the caller's variables and no `.env` file, so nothing can point it at production or put
// a stray variable in the bundle. It checks that wrangler.toml's `staging` is still that Worker on
// `workers.dev` with no route, builds the staging client from this checkout (apps/desktop's
// `build:hosted staging`), finishes it (finish.mjs), runs the tests, and checks that wrangler's own
// dry run names that Worker. Then it deploys, prints the URL and version id, and checks every
// header on the live URL (check-live.mjs). Production is Ryan's to deploy, by hand (README.md).
//
// The guards are the relay's (`relay/scripts/staging-target.mjs`), which use only Node's own
// modules, so the staging deploys can't drift apart.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { unstable_readConfig } from "wrangler";

import { childEnv, deployed, emptyEnvFile, requireTarget } from "../../relay/scripts/staging-target.mjs";

const ENVIRONMENT = "staging";
const WORKER = "parallax-web-staging";
const web = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(web);
const config = join(web, "wrangler.toml");
const wrangler = join(web, "node_modules", ".bin", "wrangler");
const env = childEnv(process.env);

function fail(message) {
  console.error(`deploy-staging: ${message}`);
  process.exit(1);
}

/** Runs `command`, and stops when it fails, saying `what`. */
function run(command, args, cwd, what, extra = {}) {
  const result = spawnSync(command, args, { cwd, env: { ...env, ...extra }, stdio: "inherit" });
  if (result.error) fail(`${what} didn't run: ${result.error.message}.`);
  if (result.status !== 0) fail(`${what} failed. Nothing was deployed.`);
}

if (process.argv.length > 2) fail("it takes no arguments. It deploys only to staging.");

const resolved = unstable_readConfig({ config, env: ENVIRONMENT });
const routes = [resolved.route, ...(resolved.routes ?? [])].filter(Boolean);
if (resolved.name !== WORKER || resolved.workers_dev !== true || routes.length)
  fail(`wrangler.toml's [env.${ENVIRONMENT}] must be the Worker ${WORKER} on workers.dev with no routes.`);

if (!existsSync(join(repo, "packages", "relay-tls", "pkg", "parallax_browser_tls_bg.wasm")))
  fail("the browser's TLS module isn't built. Run npm run build in packages/relay-tls first.");
run("corepack", ["pnpm", "build:hosted", ENVIRONMENT], join(repo, "apps", "desktop"), "The staging build");
run(process.execPath, [join(web, "scripts", "finish.mjs"), ENVIRONMENT], web, "Finishing the build");
run(process.execPath, ["--test", join(web, "test", "config.test.mjs"), join(web, "test", "build.test.mjs")], web, "The tests");

const scratch = mkdtempSync(join(tmpdir(), "deploy-staging-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
// Every wrangler command here names the config and the environment itself, and reads no `.env`.
const target = ["--config", config, "--env", ENVIRONMENT, "--env-file", emptyEnvFile(scratch)];

try {
  requireTarget(WORKER, { wrangler, target, cwd: web, env });
} catch (error) {
  fail(`${error.message}. Nothing was deployed.`);
}

const output = join(scratch, "wrangler.ndjson");
run(wrangler, ["deploy", ...target], web, "wrangler deploy", { WRANGLER_OUTPUT_FILE_PATH: output });
const done = deployed(output);
if (!done) fail("wrangler didn't report a deploy.");
console.log(`\nWorker:  ${done.worker_name}`);
console.log(`URL:     ${(done.targets ?? []).join(" ")}`);
console.log(`Version: ${done.version_id}`);
if (done.worker_name !== WORKER) fail(`wrangler deployed to ${done.worker_name}, not ${WORKER}. Tell Ryan now.`);

// A new version can take a few seconds to reach every edge.
for (let attempt = 1; ; attempt++) {
  const check = spawnSync(process.execPath, [join(web, "scripts", "check-live.mjs"), ENVIRONMENT], { cwd: web, env, stdio: "inherit" });
  if (check.status === 0) break;
  if (attempt === 6) fail("the live staging URL doesn't send every header. See above.");
  await new Promise((resolve) => setTimeout(resolve, 5_000));
}
