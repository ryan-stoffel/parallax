import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
// The storage in memory on Linux, as in ../vitest.config.ts (PLX-1924).
if (existsSync("/dev/shm")) process.env.TMPDIR = "/dev/shm";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
export default defineConfig({ test: { include: ["proof/*.test.ts"],
  // A poll ends as soon as its answer is right, and fails after 5 s if it never is. That has to stay
  // under the 7 s of `HOST_WAIT` in ../src/host.ts. An open that waits for plxd gives up by itself
  // then, so a longer poll would see a stuck count clear, and pass. The test's own limit comes after
  // the poll's, so a red one says what it saw (PLX-1924).
  testTimeout: 15_000, expect: { poll: { timeout: 5_000 } },
}, plugins: [cloudflareTest({
  wrangler: { configPath: "./proof.toml" }, miniflare: { bindings: {
    CLERK_ISSUER: "https://clerk.test", CLERK_CLIENT_IDS: "mp9Q72aAbB0LC83O",
    CLERK_JWKS: JSON.stringify({keys:[{...publicKey.export({format:"jwk"}),kid:"test",alg:"RS256"}]}),
    TEST_CLERK_KEY: JSON.stringify({...privateKey.export({format:"jwk"}),kid:"test"}),
  } },
})] });
