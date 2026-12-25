import { expect, test, vi } from "vite-plus/test";

import { previewPath, previewHtml } from "./previewTunnel";

vi.mock("electron", () => ({}));

test("the isolated preview only reads paths from its own origin", () => {
  const origin = "plx-preview://site";
  expect(previewPath("plx-preview://site/a.css?x=1#foo", "GET", origin)).toBe("/a.css?x=1");
  expect(previewPath("plx-preview://site/", "POST", origin)).toBeUndefined();
  for (const url of [
    "file:///tmp/example",
    "http://localhost:3000/",
    "https://example.org/",
    "app://renderer/",
    "plx-preview://other/",
    "plx-preview://site@other/",
    "plx-preview://site:80/",
    "plx-preview://site//host/",
  ]) {
    expect(previewPath(url, "GET", origin)).toBeUndefined();
  }
});

test("the preview strips speculative connections before Chromium sees the page", () => {
  const safe = previewHtml(
    `<meta http-equiv="x-dns-prefetch-control" content="on"><link rel="dns&#45;prefetch" href="//unwanted.invalid"><noscript><LINK REL=preconnect href="//unwanted.invalid"></noscript><link rel="stylesheet" href="/style.css"><p>東京</p>`,
  );
  expect(safe).not.toContain("unwanted");
  expect(safe).not.toContain("http-equiv");
  expect(safe).toContain("/style.css");
  expect(safe).toContain("東京");
});
