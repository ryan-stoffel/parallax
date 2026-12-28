// Takes the picture at the head of each reading page, assets/pieces/*.webp: the home page's keys, set
// out in pieces.js. The pages show the pictures and load no models.
//
//   pnpm dev                                      # in another terminal
//   CHROME=/path/to/chrome node art/pieces.mjs [http://localhost:8787] [name ...]
//
// Run `pnpm build` after it.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { knowing } from "../build.mjs";
import { run, send, wait } from "./chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
const [url = "http://localhost:8787", ...only] = process.argv.slice(2);
const out = join(here, "../assets/pieces");
mkdirSync(out, { recursive: true });

const files = Object.fromEntries(readdirSync(join(here, "../public/assets/models")).map((name) => [name.replace(/\.\w+(?=\.bin$)/, ""), `/assets/models/${name}`]));
const { outputFiles } = await build({ entryPoints: [join(here, "pieces.js")], bundle: true, format: "iife", globalName: "pieces", plugins: [knowing({ files })], write: false });
await send("Page.navigate", { url });
await wait(2500);
await send("Runtime.evaluate", { expression: outputFiles[0].text.replace(/^(?:"use strict";\s*)?var pieces/m, "globalThis.pieces") });
for (const name of only.length ? only : await run(() => pieces.names)) {
  const bytes = Buffer.from(await run((name) => pieces.take(name), name), "base64");
  writeFileSync(join(out, `${name}.webp`), bytes);
  console.log(`${name}.webp ${bytes.length}`);
}
process.exit();
