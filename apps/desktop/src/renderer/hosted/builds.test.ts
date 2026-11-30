import { expect, test } from "vite-plus/test";

import { buildProblems, HOSTED_BUILDS, hostedCsp } from "./builds";

test("production's policy is exactly 0108's, and staging's names only its own relay and Clerk", () => {
  expect(hostedCsp(HOSTED_BUILDS.production)).toBe(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; manifest-src 'self'; connect-src 'self' blob: https://relay.parallax.codes wss://relay.parallax.codes https://clerk.parallax.codes; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  );
  const staging = hostedCsp(HOSTED_BUILDS.staging);
  expect(staging).toContain(
    "connect-src 'self' blob: https://parallax-relay-staging.stoffel-thomas-ryan.workers.dev wss://parallax-relay-staging.stoffel-thomas-ryan.workers.dev https://adjusted-mastodon-8705.clerk.accounts.dev;",
  );
  expect(staging).not.toContain("parallax.codes");
});

test("each build reaches its own Clerk instance with its own OAuth application", () => {
  expect(HOSTED_BUILDS.production).toMatchObject({
    clerk: "https://clerk.parallax.codes",
    clientId: "0WKpwzdJpSLpzrrw",
  });
  expect(HOSTED_BUILDS.staging).toMatchObject({
    clerk: "https://adjusted-mastodon-8705.clerk.accounts.dev",
    clientId: "ogA2kPLnrMcCNsws",
  });
});

const page = (head: string) =>
  `<!doctype html><html><head>${head}</head><body><div id="root"></div></body></html>`;
const clean = {
  modules: ["/repo/apps/desktop/src/renderer/hosted.ts", "/repo/node_modules/react/index.js"],
  files: [
    {
      name: "assets/hosted.js",
      text: `const b={relay:"https://relay.parallax.codes",clerk:"https://clerk.parallax.codes",clientId:"0WKpwzdJpSLpzrrw"}`,
    },
  ],
  html: page(
    `<script type="module" src="/assets/hosted.js"></script><link rel="stylesheet" href="/assets/hosted.css">`,
  ),
};

test("a build with only its own files and client id ships", () => {
  expect(buildProblems("production", clean)).toEqual([]);
});

test("Clerk's SDK, the other build's id or hosts, or a script from elsewhere fails the build", () => {
  expect(
    buildProblems("production", {
      ...clean,
      modules: [...clean.modules, "/repo/node_modules/@clerk/clerk-js/dist/clerk.mjs"],
    }),
  ).toEqual(["it bundles Clerk's SDK: /repo/node_modules/@clerk/clerk-js/dist/clerk.mjs"]);
  expect(buildProblems("staging", clean)).toEqual([
    "assets/hosted.js holds the production build's OAuth client id",
    "assets/hosted.js holds the production build's Clerk host",
    "assets/hosted.js holds the production build's relay host",
  ]);
  const stagingHosts = {
    name: "assets/chunk.js",
    text: `fetch("https://adjusted-mastodon-8705.clerk.accounts.dev/oauth/token");new WebSocket("wss://parallax-relay-staging.stoffel-thomas-ryan.workers.dev")`,
  };
  expect(buildProblems("production", { ...clean, files: [...clean.files, stagingHosts] })).toEqual([
    "assets/chunk.js holds the staging build's Clerk host",
    "assets/chunk.js holds the staging build's relay host",
  ]);
  for (const tag of [
    `<script src="https://clerk.parallax.codes/npm/@clerk/clerk-js.js"></script>`,
    `<script src="//relay.parallax.codes/x.js"></script>`,
    `<link rel="modulepreload" href="https://cdn.example/x.js">`,
    `<script>alert(1)</script>`,
  ])
    expect(buildProblems("production", { ...clean, html: page(tag) })).toHaveLength(1);
});
