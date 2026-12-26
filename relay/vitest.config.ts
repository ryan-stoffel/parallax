import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// In memory on Linux. Miniflare keeps the objects' and the rate limiter's storage in the temporary
// folder and syncs each write, so a busy disk held tests up past their limit (PLX-1924).
if (existsSync("/dev/shm")) process.env.TMPDIR = "/dev/shm";

// A local Clerk: tests sign session tokens with this key, and the relay checks them against its
// JWKS instead of fetching Clerk's.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "test";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"] },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          // Two instances, as while accounts move to production (PLX-1049): tokens are this
          // test's, and the development instance's for the tests of keeping them apart.
          CLERK_ISSUER: "https://clerk.test,https://adjusted-mastodon-8705.clerk.accounts.dev",
          CLERK_CLIENT_IDS: "mp9Q72aAbB0LC83O,SXDueyOLOJ2v4Vmq",
          // The hosted browser client's application on this test's instance only (0108).
          CLERK_HOSTED_CLIENT_IDS: "hosted_app,",
          CLERK_JWKS: JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" }] }),
          TEST_CLERK_KEY: JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid }),
          // Each instance's webhook secret, in the same order (PLX-1612).
          CLERK_WEBHOOK_SECRETS: [0, 1].map(() => `whsec_${randomBytes(24).toString("base64")}`).join(),
          // Production turns spare placement on (PLX-1544). Tests keep it off, and the placement
          // tests turn it on themselves.
          SPARE_PLACEMENT_TRIES: "0",
        },
      },
    }),
  ],
});
