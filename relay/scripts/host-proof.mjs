// Launch only on the disposable Linux PR runner. No inherited service credentials or proxy.
// `node scripts/host-proof.mjs [delay...]` runs the proof with each per-direction delay in ms, or
// with 0, 20, and 50 when none is given. `node scripts/host-proof.mjs build` only compiles it, in
// the same environment, so the runs after it compile nothing.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
const args = process.argv.slice(2);
const build = args.length === 1 && args[0] === "build";
if (!build && !args.every(arg => /^\d+$/.test(arg))) {
  console.error("usage: node scripts/host-proof.mjs [build | delay...]");
  process.exit(2);
}
const delays = args.length ? args.map(Number) : [0,20,50];
const root = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "plx-host-proof-"));
const bin = join(root,"bin"); mkdirSync(bin);
writeFileSync(join(bin,"tailscale"),"#!/bin/sh\nexit 1\n",{mode:0o700});
// Cargo's build settings come too, such as the CARGO_INCREMENTAL=0 rust-cache sets. Without them
// cargo builds again what the job restored. CARGO_REGISTRY_*, CARGO_REGISTRIES_*, and CARGO_HTTP_*
// stay out, since they can hold a token or a proxy.
const settings = Object.keys(process.env).filter(k => /^CARGO_(INCREMENTAL$|BUILD_|PROFILE_|TARGET_)/.test(k));
const env = Object.fromEntries(["PATH","RUSTUP_HOME","CARGO_HOME","RUSTUP_TOOLCHAIN","LD_LIBRARY_PATH","SYSTEMROOT",...settings]
  .filter(k => process.env[k]).map(k => [k,process.env[k]]));
Object.assign(env,{RUSTUP_HOME:process.env.RUSTUP_HOME ?? join(homedir(),".rustup"),
  CARGO_HOME:process.env.CARGO_HOME ?? join(homedir(),".cargo"),PATH:`${bin}:${env.PATH}`,HOME:root,XDG_CONFIG_HOME:join(root,"config"),
  XDG_DATA_HOME:join(root,"data"),TMPDIR:root,WRANGLER_SEND_METRICS:"false",CI:"true",RUST_BACKTRACE:"1",PLX_HOST_PROOF:"1"});
const run = (command,argv,extra) => new Promise(resolve => {
  spawn(command,argv,{env:{...env,...extra},stdio:"inherit"}).on("exit", code => resolve(code ?? 1));
});
// `--workspace` picks the dependency features check-rust and rust-cache.yml build with. `-p plxd`
// picks others and compiles 40 crates again (PLX-1812).
const test = ["test","--workspace","--test","server","--locked","--features","plxd/host-routing-proof"];
if (build) process.exit(await run("cargo",[...test,"--no-run"]));
for (const delay of delays) {
  console.log(JSON.stringify({hostProofLegDelayMs:delay}));
  const code = await run(process.execPath,["scripts/e2e.mjs","cargo",...test,"relay::host_proof::","--","--nocapture","--test-threads=1"],
    {PLX_HOST_PROOF_DELAY_MS:String(delay)});
  if (code !== 0) process.exit(code);
}
