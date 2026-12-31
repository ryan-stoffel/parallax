import { request } from "node:http";
import { expect, test } from "vite-plus/test";

import { serveCallback } from "./loopback";

const never = async () => "unreachable";

test("answers only to its own address and path, so a DNS-rebound name gets nothing", async () => {
  const { redirectUri, close } = await serveCallback("s", never);
  const { port } = new URL(redirectUri);
  const status = await new Promise((resolve) =>
    request(
      {
        host: "127.0.0.1",
        port,
        path: "/callback?state=s&code=c",
        headers: { host: `evil.test:${port}` },
      },
      (res) => resolve(res.statusCode),
    ).end(),
  );
  expect(status).toBe(403);
  expect((await fetch(new URL("/", redirectUri))).status).toBe(404);
  close();
});

test("takes one callback with the state, and resolves to why it stopped", async () => {
  const codes: string[] = [];
  const page = await serveCallback("s", async (code) => {
    codes.push(code);
    return undefined;
  });
  expect((await fetch(`${page.redirectUri}?state=t&code=a`)).status).toBe(403);
  expect(await (await fetch(`${page.redirectUri}?state=s&code=b`)).text()).toContain("Signed in");
  await expect(page.done).resolves.toBeUndefined();
  expect(codes).toEqual(["b"]);

  const refused = await serveCallback("s", never);
  const failure = await fetch(`${refused.redirectUri}?state=s&error_description=Secret`);
  expect(await failure.text()).not.toContain("Secret");
  await expect(refused.done).resolves.toBe("Secret");

  const closed = await serveCallback("s", never);
  closed.close();
  await expect(closed.done).resolves.toContain("cancelled");
  await expect((await serveCallback("s", never, 10)).done).resolves.toContain("timed out");
});

test("a second step takes the same tab on, with its own state, and only its own callback ends the wait", async () => {
  const page = await serveCallback("s", async () => ({
    url: "https://clerk.test/next",
    state: "t",
    take: async (code) => (code === "good" ? undefined : "no"),
  }));
  const back = await fetch(`${page.redirectUri}?state=s&code=a`, { redirect: "manual" });
  expect([back.status, back.headers.get("location")]).toEqual([302, "https://clerk.test/next"]);
  await expect(page.first).resolves.toBeUndefined();
  expect(page.answered()).toBe(false);
  expect((await fetch(`${page.redirectUri}?state=s&code=good`)).status).toBe(403);
  const end = await fetch(`${page.redirectUri}?state=t&code=bad`);
  expect(await end.text()).toContain("choose Finish signing in");
  await expect(page.done).resolves.toBe("no");
  expect(page.answered()).toBe(true);
});
