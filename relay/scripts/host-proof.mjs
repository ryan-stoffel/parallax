// Launch only on the disposable Linux PR runner. No inherited service credentials or proxy.
// `node scripts/host-proof.mjs [delay...]` runs the proof with each per-direction delay in ms, or
// with 0, 20, and 50 when none is given. `node scripts/host-proof.mjs build` only compiles it, in
// the same environment, so the runs after it compile nothing.
//
// Each delay gets two hosts, and all of them run at once, since they mostly wait for the network
// (PLX-1886). A host has a relay, a delay proxy, and a plxd of its own, so it shares only the runner
// with the others. It runs every gate, and half of its delay's clients.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir, homedir } from "node:os";
import { CALLS, clientsOf, finish, GATES, Host, opened, PAIRS, ungiven } from "./host-proof-check.mjs";
const args = process.argv.slice(2);
const build = args.length === 1 && args[0] === "build";
if (!build && !args.every(arg => /^\d+$/.test(arg))) {
  console.error("usage: node scripts/host-proof.mjs [build | delay...]");
  process.exit(2);
}
const delays = args.length ? args.map(Number) : [0,20,50];
// In memory on Linux. plxd and the relay sync what they write, about 3 MB for each client, so on a
// runner with a slow disk the six hosts held up each other's clients (PLX-1886).
const temp = () => mkdtempSync(join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "plx-host-proof-"));
// Cargo's build settings come too, such as the CARGO_INCREMENTAL=0 rust-cache sets. Without them
// cargo builds again what the job restored. CARGO_REGISTRY_*, CARGO_REGISTRIES_*, and CARGO_HTTP_*
// stay out, since they can hold a token or a proxy.
const settings = Object.keys(process.env).filter(k => /^CARGO_(INCREMENTAL$|BUILD_|PROFILE_|TARGET_)/.test(k));
/** The environment for one build or host, with a HOME of its own. */
function isolated() {
  const root = temp(), bin = join(root,"bin"); mkdirSync(bin);
  writeFileSync(join(bin,"tailscale"),"#!/bin/sh\nexit 1\n",{mode:0o700});
  const env = Object.fromEntries(["PATH","RUSTUP_HOME","CARGO_HOME","RUSTUP_TOOLCHAIN","LD_LIBRARY_PATH","SYSTEMROOT",...settings]
    .filter(k => process.env[k]).map(k => [k,process.env[k]]));
  return Object.assign(env,{RUSTUP_HOME:process.env.RUSTUP_HOME ?? join(homedir(),".rustup"),
    CARGO_HOME:process.env.CARGO_HOME ?? join(homedir(),".cargo"),PATH:`${bin}:${env.PATH}`,HOME:root,XDG_CONFIG_HOME:join(root,"config"),
    XDG_DATA_HOME:join(root,"data"),TMPDIR:root,WRANGLER_SEND_METRICS:"false",CI:"true",RUST_BACKTRACE:"1",PLX_HOST_PROOF:"1"});
}
// `--workspace` picks the dependency features check-rust and rust-cache.yml build with. `-p plxd`
// picks others and compiles 40 crates again (PLX-1812).
const test = ["test","--workspace","--test","server","--locked","--features","plxd/host-routing-proof"];
// Always compiled first, so no host waits for it. After `build` there's nothing left to compile.
const cargo = spawn("cargo",[...test,"--no-run"],{env:isolated(),stdio:"inherit"});
const compiled = await new Promise(resolve => cargo.on("exit", code => resolve(code ?? 1)));
if (build || compiled) process.exit(compiled);

// For each delay. More hosts would each run fewer clients in a row, and a slow leak needs many: on
// some hosts PLX-1605 left its first stream only after 20 (PLX-1886).
const HOSTS = 2;
// A host that hangs is stopped here, before the step's own limit, so that its output still prints.
const LIMIT_S = 300;
const logs = process.env.PLX_HOST_PROOF_LOGS ?? temp();
const began = Date.now();
const elapsed = () => `${((Date.now() - began) / 1000).toFixed(1)} s`;
// The slowest delay first. It ends last, so starting the others up to 5 s later costs nothing.
const hosts = [...delays].sort((a, b) => b - a).flatMap(delay => Array.from({length:HOSTS}, (_, i) =>
  new Host(delay, i + 1, i * PAIRS / HOSTS, (i + 1) * PAIRS / HOSTS)));

/** Runs one host to its end, and returns why it didn't pass. */
async function run(host, index) {
  await sleep(index * 1000);
  const child = spawn(process.execPath,["scripts/e2e.mjs","cargo",...test,"relay::host_proof::","--","--nocapture","--test-threads=1"],{
    detached:true,stdio:["ignore","pipe","pipe"],env:{...isolated(),
      PLX_HOST_PROOF_DELAY_MS:String(host.delay),PLX_HOST_PROOF_PAIRS:`${host.first}..${host.end}`,
      // The hosts' turns to start a client, spread over the 3 s from one of a host's clients to its next.
      PLX_HOST_PROOF_TURN_MS:String(Math.floor(index * 3000 / hosts.length)),
      // Below the ports Linux gives out, and the ones the test takes from 20000 on.
      PLX_E2E_PORT:String(19000 + index)}});
  const log = join(logs,`native-${host.delay}ms-host${host.number}.log`);
  const output = [];
  for (const stream of [child.stdout,child.stderr]) createInterface({input:stream}).on("line", line => {
    output.push(line); appendFileSync(log,`${line}\n`);
    const gates = host.gates.length;
    host.read(line);
    if (host.gates.length > gates) console.log(`${elapsed().padStart(8)}  ${host.name}  ${host.gates.at(-1)}`);
  });
  let stopped;
  const limit = setTimeout(() => {
    stopped = `still running after ${LIMIT_S} s, so it was stopped`;
    try { process.kill(-child.pid,"SIGKILL"); } catch {} // It ended just now.
  }, LIMIT_S * 1000 - (Date.now() - began));
  const ended = await new Promise(resolve => {
    const end = (code, signal) => resolve(code ?? `killed by ${signal}`);
    child.on("close", end);
    // Wrangler shares the output and can outlive the test, so the end of the output isn't waited for long.
    child.on("exit", (code, signal) => setTimeout(end,2000,code,signal));
  });
  clearTimeout(limit);
  const failures = host.failures(stopped ?? ended);
  // GitHub folds a group. A host that failed stays open.
  console.log(failures.length ? `\n${host.name} FAILED at ${elapsed()}` : `::group::${host.name} passed at ${elapsed()}`);
  console.log(output.join("\n"));
  if (!failures.length) console.log("::endgroup::");
  return failures;
}

const others = (await Promise.all(hosts.map(run))).flat();
const failures = [...hosts.flatMap(host => host.leaks()), ...others, ...ungiven(delays,hosts)];
const clients = delays.length * clientsOf(0,PAIRS).length;
/** The fullest minute at any relay, such as "20 of the 30 opens". */
const fullest = name => {
  const counts = hosts.flatMap(host => host.limits[name] ?? []);
  return `${Math.max(0, ...counts.map(count => count.fullest))} of the ${counts[0]?.limit} ${name}`;
};
finish(failures.length ? `\nThe host proof failed after ${elapsed()}:\n${failures.join("\n")}`
  : `\nThe host proof passed in ${elapsed()}: ${clients} clients made ${CALLS} calls each, and ${hosts.length} hosts passed all ${GATES.length - 1} gates.`
    + ` They opened ${opened(hosts)}. The fullest minute at any relay had ${fullest("opens")} and ${fullest("spares")} it allows.`,
  failures.length ? 1 : 0);
