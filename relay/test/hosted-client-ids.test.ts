import { describe, expect, it } from "vitest";

import { accountOf, DEVELOPMENT, verifyAccount } from "../src/clerk";
import wrangler from "../wrangler.toml?raw";
import { session, testEnv } from "./helpers";

// The hosted client's Clerk applications (0108, PLX-1654), as wrangler.toml deploys them.
const PRODUCTION = "https://clerk.parallax.codes";
const WEB = "0WKpwzdJpSLpzrrw";
const WEB_STAGING = "ogA2kPLnrMcCNsws";

/** A table's text in wrangler.toml, up to the next table header. */
function table(name: string) {
  const start = wrangler.indexOf(`\n[${name}]\n`);
  if (start < 0) throw new Error(`no [${name}] in wrangler.toml`);
  const body = wrangler.slice(start + name.length + 4);
  const end = body.search(/^\[/m);
  return end < 0 ? body : body.slice(0, end);
}

/** The test env with a table's Clerk vars, keeping the test JWKS, which signs any issuer's tokens. */
function deployed(name: string) {
  const vars = table(name);
  const read = (key: string) => vars.match(new RegExp(`^${key} = "([^"]*)"$`, "m"))?.[1];
  return {
    ...testEnv,
    CLERK_ISSUER: read("CLERK_ISSUER"),
    CLERK_CLIENT_IDS: read("CLERK_CLIENT_IDS"),
    CLERK_HOSTED_CLIENT_IDS: read("CLERK_HOSTED_CLIENT_IDS"),
  };
}

const hosted = (iss: string, clientId: string) =>
  session("user_web", { iss, client_id: clientId, sid: undefined });

describe("the hosted client's applications in wrangler.toml", () => {
  it("production takes the production app and refuses the staging app's", async () => {
    const env = deployed("vars");
    expect(table("vars")).not.toContain(WEB_STAGING);
    expect(await verifyAccount(env, await hosted(PRODUCTION, WEB))).toEqual({
      user: accountOf(PRODUCTION, "user_web"),
      hosted: true,
    });
    expect(await verifyAccount(env, await hosted(DEVELOPMENT, WEB_STAGING))).toBeNull();
    expect(await verifyAccount(env, await hosted(PRODUCTION, WEB_STAGING))).toBeNull();
    expect(await verifyAccount(env, await hosted(DEVELOPMENT, WEB))).toBeNull();
  });

  it("staging takes each app on its own instance only", async () => {
    const env = deployed("env.staging.vars");
    expect(await verifyAccount(env, await hosted(PRODUCTION, WEB))).toEqual({
      user: accountOf(PRODUCTION, "user_web"),
      hosted: true,
    });
    expect(await verifyAccount(env, await hosted(DEVELOPMENT, WEB_STAGING))).toEqual({
      user: accountOf(DEVELOPMENT, "user_web"),
      hosted: true,
    });
    expect(await verifyAccount(env, await hosted(PRODUCTION, WEB_STAGING))).toBeNull();
    expect(await verifyAccount(env, await hosted(DEVELOPMENT, WEB))).toBeNull();
  });
});
