import { afterEach, expect, test, vi } from "vite-plus/test";

import { HOSTED_BUILDS } from "./builds";
import { pkceChallenge } from "./crypto";
import { authorizeUrl, finishSignIn } from "./oauth";

/** sessionStorage, for one test. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

afterEach(() => vi.unstubAllGlobals());

const build = HOSTED_BUILDS.staging;

test("sign-in goes to the build's Clerk with PKCE S256, its own redirect, and no offline_access", async () => {
  const storage = memoryStorage();
  const url = new URL(await authorizeUrl(build, "h".repeat(43), storage));
  expect(url.origin + url.pathname).toBe(`${build.clerk}/oauth/authorize`);
  const params = Object.fromEntries(url.searchParams);
  expect(params).toMatchObject({
    response_type: "code",
    client_id: "ogA2kPLnrMcCNsws",
    redirect_uri: "https://parallax-web-staging.stoffel-thomas-ryan.workers.dev/oauth/callback",
    scope: "profile email",
    code_challenge_method: "S256",
  });
  const kept = JSON.parse(storage.getItem("parallax.signIn")!);
  expect(params["state"]).toBe(kept.state);
  expect(params["code_challenge"]).toBe(await pkceChallenge(kept.verifier));
  expect(kept.connect).toBe("h".repeat(43));
});

test("a callback trades its code with the verifier, once, and only with the state it started", async () => {
  const storage = memoryStorage();
  const sent = new URL(await authorizeUrl(build, undefined, storage));
  const { verifier } = JSON.parse(storage.getItem("parallax.signIn")!);
  const callback = (state: string) =>
    new URL(`${build.origin}/oauth/callback?code=c0de&state=${state}`);

  const token = vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.credentials).toBe("omit");
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      grant_type: "authorization_code",
      code: "c0de",
      redirect_uri: `${build.origin}/oauth/callback`,
      client_id: build.clientId,
      code_verifier: verifier,
    });
    return Response.json({ access_token: "at", expires_in: 86_400 });
  });
  vi.stubGlobal("fetch", token);
  await expect(finishSignIn(build, callback("forged"), storage)).rejects.toThrow(
    "That sign-in didn't start here",
  );
  // The state is forgotten on any return, so the real one can't be replayed after a forged one.
  await expect(
    finishSignIn(build, callback(sent.searchParams.get("state")!), storage),
  ).rejects.toThrow();
  expect(token).not.toHaveBeenCalled();

  const again = new URL(await authorizeUrl(build, undefined, storage));
  const fresh = JSON.parse(storage.getItem("parallax.signIn")!).verifier;
  token.mockImplementationOnce(async (_url, init) => {
    expect((init.body as URLSearchParams).get("code_verifier")).toBe(fresh);
    return Response.json({ access_token: "at", expires_in: 3600 });
  });
  const signed = await finishSignIn(
    build,
    callback(again.searchParams.get("state")!),
    storage,
    () => 1000,
  );
  expect(signed).toEqual({ token: "at", issuedAt: 1000, expiresAt: 1000 + 3_600_000 });
  expect(token).toHaveBeenCalledWith(`${build.clerk}/oauth/token`, expect.anything());
});

test("a sign-in that started here and didn't finish names its computer, and the tab keeps nothing", async () => {
  const storage = memoryStorage();
  const connect = "h".repeat(43);
  const callback = async (rest: string) => {
    const sent = new URL(await authorizeUrl(build, connect, storage));
    return new URL(
      `${build.origin}/oauth/callback?${rest}&state=${sent.searchParams.get("state")}`,
    );
  };
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 400 }));
  for (const rest of ["error=access_denied", "code=c0de"]) {
    await expect(finishSignIn(build, await callback(rest), storage)).rejects.toMatchObject({
      connect,
    });
    expect(storage.length).toBe(0);
  }

  // A callback another page started says nothing of what this tab was connecting to.
  await authorizeUrl(build, connect, storage);
  const forged = new URL(`${build.origin}/oauth/callback?code=c0de&state=forged`);
  const error: unknown = await finishSignIn(build, forged, storage).catch((e: unknown) => e);
  expect(error).toMatchObject({ connect: undefined });
});
