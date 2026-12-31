#!/usr/bin/env node
// Runs plxd's relay test (daemon/tests/server/relay.rs) against this Worker under `wrangler dev`,
// with a local Clerk: a fresh RSA key whose JWKS the relay trusts, and session tokens it signed.
// A second instance on loopback stands in for production in the move from development (PLX-1465):
// it serves the same JWKS over HTTP, since plxd reads production's keys itself.
// Arguments replace the cargo command, such as `node scripts/e2e.mjs cargo test --release ...`.
import { spawn, spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { delayDuplex } from "./delay-duplex.mjs";

const proof = process.env.PLX_HOST_PROOF === "1";
// The proof, or `PLX_E2E_DELAY_MS` alone, puts a TLS front and a fixed per-direction delay before
// the production Worker.
const fronted = proof || process.env.PLX_E2E_DELAY_MS !== undefined;
const relayDir = dirname(dirname(fileURLToPath(import.meta.url)));
const issuer = "https://clerk.e2e";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "e2e", alg: "RS256" }] };

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const sessionToken = (sub, iss = issuer) => {
  const input = `${encode({ alg: "RS256", kid: "e2e", typ: "JWT" })}.${encode({
    sub,
    sid: "sess_e2e",
    iss,
    iat: now,
    nbf: now,
    exp: now + 3600,
  })}`;
  return `${input}.${createSign("RSA-SHA256").update(input).sign(privateKey).toString("base64url")}`;
};

// Wrangler binds the port seconds after it's picked, so host-proof.mjs, which starts six of these at
// once, names one for each that the OS won't hand out meanwhile (PLX-1886).
const port = Number(process.env.PLX_E2E_PORT) || await new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const keys = createHttpServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  // In Cloudflare's place, for the test server in daemon/tests/common/turn_server.rs (0118).
  const turn = { iceServers: [{ urls: [], username: "user", credential: "credential" }] };
  // Nothing used, so the relay gives credentials out.
  const usage = { data: { viewer: { accounts: [{ days: [], today: [] }] } }, errors: null };
  res.end(JSON.stringify(req.url.startsWith("/v1/turn/") ? turn : req.url === "/client/v4/graphql" ? usage : jwks));
});
await new Promise((resolve) => keys.listen(0, "127.0.0.1", resolve));
keys.unref();
const production = `http://127.0.0.1:${keys.address().port}`;
const scratch = mkdtempSync(join(tmpdir(), "plx-relay-e2e-"));
const envFile = join(scratch, ".env");
// A third issuer gives the removal test its own relay account for the same user id, since the
// tests together register more computers than one account holds.
const removals = `${issuer}/removals`;
// Only for the tests that PLXD_TEST_TURN turns on.
const turn = process.env.PLXD_TEST_TURN
  ? `TURN_API=${production}\nTURN_KEY_ID=e2e\nTURN_KEY_API_TOKEN=e2e\nTURN_ACCOUNT_ID=e2e\nTURN_USAGE_TOKEN=e2e\nTURN_USERS=user_e2e\n`
  : "";
writeFileSync(envFile, `CLERK_ISSUER=${issuer},${production},${removals}\nCLERK_JWKS='${JSON.stringify(jwks)}'\n${turn}`);

const wrangler = spawn(
  join(relayDir, "node_modules", ".bin", "wrangler"),
  // Without a debugger port of its own, copies that start together pick the same one, and fail.
  ["dev", "--local", ...(proof ? ["--config", "proof.toml"] : []), "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0", "--env-file", envFile,
    "--persist-to", join(scratch, "state"), "--show-interactive-dev-session=false", "--log-level", "warn"],
  { cwd: relayDir, stdio: ["ignore", "inherit", "inherit"], detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
const stop = () => {
  try {
    process.kill(-wrangler.pid, "SIGTERM");
  } catch {}
  rmSync(scratch, { recursive: true, force: true });
};
/** Ends without a result from the command, and says `why` in a line that host-proof.mjs repeats. */
const fail = (why) => {
  stop();
  console.error(`e2e.mjs: ${why}`);
  process.exit(1);
};

let url = `http://127.0.0.1:${port}`;
// Aborted, with why, once the relay can't start any more. That also ends a request that nobody
// answers, as when something else holds the port, which would otherwise wait 5 minutes (PLX-1912).
const over = new AbortController();
wrangler.on("error", (error) => over.abort(error.message));
wrangler.on("exit", (code, signal) => over.abort(`wrangler dev ended with ${signal ?? `exit code ${code}`}`));
const limit = setTimeout(() => over.abort("it didn't answer within 60 s"), 60_000);
for (;;) {
  const answer = await fetch(`${url}/v1/hosts`, { signal: over.signal }).catch(() => null);
  if (answer?.status === 401) break;
  if (over.signal.aborted) fail(`the relay didn't start: ${over.signal.reason}`);
  await new Promise((resolve) => setTimeout(resolve, 250));
}
clearTimeout(limit);
if (turn) {
  // `wrangler dev` never runs the Worker's schedule itself, and without it the relay gives out no
  // TURN credential.
  const schedule = () => fetch(`http://127.0.0.1:${port}/cdn-cgi/local/scheduled`).catch(() => null);
  if (!(await schedule())?.ok) fail("the relay's schedule didn't run");
  setInterval(schedule, 60_000).unref();
}

let front;
let delayed;
let ca;
if (fronted) {
  ca = join(scratch, "ca.pem");
  const caKey = join(scratch, "ca-key.pem");
  const key = join(scratch, "server-key.pem");
  const leaf = join(scratch, "server.pem");
  const csr = join(scratch, "server.csr");
  const extensions = join(scratch, "server.ext");
  writeFileSync(extensions, [
    "basicConstraints=critical,CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    "subjectAltName=IP:127.0.0.1,DNS:localhost",
    "subjectKeyIdentifier=hash",
    "authorityKeyIdentifier=keyid,issuer",
  ].join("\n"));
  const openssl = args => {
    if (spawnSync("openssl", args, {stdio:"ignore"}).status !== 0)
      throw new Error("fixture certificate generation/verification failed");
  };
  try {
    openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256",
      "-subj", "/CN=Parallax proof CA", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
      "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "subjectKeyIdentifier=hash",
      "-keyout", caKey, "-out", ca]);
    openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
      "-keyout", key, "-out", csr]);
    openssl(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial",
      "-days", "1", "-sha256", "-extfile", extensions, "-out", leaf]);
    if (!new X509Certificate(readFileSync(ca)).ca || new X509Certificate(readFileSync(leaf)).ca)
      throw new Error("fixture requires separate CA and end-entity certificates");
    // Verify the actual served leaf against only the generated CA before native registration.
    const verify = ["verify", "-x509_strict", "-purpose", "sslserver", "-CAfile", ca,
      "-no-CApath", "-no-CAstore"];
    openssl([...verify, "-verify_hostname", "localhost", leaf]);
    openssl([...verify, "-verify_ip", "127.0.0.1", leaf]);
    console.log("host-proof fixture PKI: CA/leaf constraints, server purpose, localhost/IP chain verified");
  } catch (error) {
    fail(error.message);
  }
  front = createHttpsServer({key:readFileSync(key), cert:readFileSync(leaf)}, (req,res) => {
    const upstream = httpRequest({hostname:"127.0.0.1",port,method:req.method,path:req.url,headers:req.headers}, answer => {
      res.writeHead(answer.statusCode, answer.headers); answer.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  front.on("upgrade", (req, socket, head) => {
    const upstream = connect(port, "127.0.0.1", () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k,v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  await new Promise(resolve => front.listen(0, "127.0.0.1", resolve));
  const delay = Number(process.env.PLX_HOST_PROOF_DELAY_MS ?? process.env.PLX_E2E_DELAY_MS ?? 0);
  delayed = createServer({allowHalfOpen:true}, socket => {
    const upstream = connect({port:front.address().port,host:"127.0.0.1",allowHalfOpen:true});
    delayDuplex(socket, upstream, delay);
  });
  await new Promise(resolve => delayed.listen(0, "127.0.0.1", resolve));
  url = `https://127.0.0.1:${delayed.address().port}`;
}
const [command, ...args] = process.argv.length > 2
  ? process.argv.slice(2)
  : ["cargo", "test", "-p", "plxd", "--test", "server", "relay::"];
const test = spawn(command, args, {
  cwd: dirname(relayDir),
  stdio: "inherit",
  // Three accounts, since the tests together register more computers than one account holds.
  env: {
    ...process.env,
    ...(ca ? {SSL_CERT_FILE:ca} : {}),
    PLXD_TEST_RELAY_URL: url,
    PLXD_TEST_RELAY_TOKEN: sessionToken("user_e2e"),
    PLXD_TEST_RELAY_CHECK_TOKEN: sessionToken("user_e2e_check"),
    PLXD_TEST_RELAY_PEERS_TOKEN: sessionToken("user_e2e_peers"),
    PLXD_TEST_RELAY_SYNC_TOKEN: sessionToken("user_e2e_sync"),
    PLXD_TEST_RELAY_REMOVAL_TOKEN: sessionToken("user_e2e", removals),
    // The move to production (PLX-1465): the user's development account, then their production one.
    PLXD_TEST_RELAY_MOVE_FROM_TOKEN: sessionToken("user_e2e_move"),
    PLXD_TEST_RELAY_MOVE_TOKEN: sessionToken("user_e2e_moved", production),
  },
});
test.on("exit", (code, signal) => {
  front?.close(); delayed?.close();
  if (signal) fail(`${command} was killed by ${signal}`);
  stop();
  process.exit(code);
});
