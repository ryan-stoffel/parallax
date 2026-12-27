// Writes what public/ has that nobody types: the scripts from src/, the documentation from docs/, and in
// each other page the parts all pages share (parts.mjs). The scripts are site.js, which every page runs,
// read.js, for the long pages, home.js, which decides whether the home page draws, docs.js, which has the
// docs' search, and stage.js, which holds three.js and the scenes. `node build.mjs` writes them, and the
// tests build them again to catch one that is out of date. esbuild is the one wrangler brings.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { docs } from "./docs-build/docs.mjs";
import { footer, head, header } from "./parts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
const LICENSE = "/*! three.js, MIT license. Its notice is at /licenses.txt */";

const notice = (path) => readFileSync(join(here, path), "utf8").trim();
/** What the site has from other projects: each thing's name, what to say of it, and its license's text. */
const NOTICES = [
  ["three.js", "Draws the models. MIT license.", notice("node_modules/three/LICENSE")],
  ["The laptop's model", "Dimensions from react-3d-mockups, MIT, Copyright (c) 2026 Ye Joo Park.", notice("art/machines/LICENSE.react-3d-mockups")],
  ["Sora", "The font of the Parallax name and of the letters on the keys. Copyright 2019 The Sora Project Authors (https://github.com/sora-xor/sora-font), under the SIL Open Font License 1.1.", notice("public/OFL.txt")],
  ["Product logos", "The Claude, OpenAI, Cursor, and GitHub logos are drawings from LobeHub's icon set (https://github.com/lobehub/lobe-icons), MIT license. Apple's is from Simple Icons (https://simpleicons.org), in the public domain under CC0 1.0. OpenCode's, Grok's, and Ollama's are from their brand kits. Every logo is a trademark of its owner.", notice("art/LICENSE.lobe-icons")],
  ["The letters on the laptop's keys", "Drawn from Inter, Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter), under the SIL Open Font License 1.1 (https://openfontlicense.org)."],
  ["Tux, the Linux penguin", "By Larry Ewing (lewing@isc.tamu.edu), made with The GIMP. The one-color drawing of it is from Codicons, Copyright (c) Microsoft Corporation, under the Creative Commons Attribution 4.0 International License (https://creativecommons.org/licenses/by/4.0/). It was changed: the font's outline was turned into an SVG path, and resized."],
  ["The globe's land", "Made with Natural Earth (https://www.naturalearthdata.com), which is in the public domain."],
];

const escaped = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
const linked = (text) =>
  escaped(text)
    .replace(/https:\/\/[^\s()]+/g, (url) => `<a href="${url}">${url.slice(8).replace(/\/$/, "")}</a>`)
    .replace(/[\w.]+@[\w.]+\w/, (address) => `<!--email_off-->${address}<!--/email_off-->`);

const notices = NOTICES.map(([name, about, license]) => `<section class="panel">
          <h2>${escaped(name)}</h2>
          <p>${linked(about)}</p>${license ? `
          <pre tabindex="0">${escaped(license.replace(/([^\n]{50}[^-\n])\n(?=[^\s-])/g, "$1 "))}</pre>` : ""}
        </section>`).join("\n        ");

/** A list of a page's own headings. It opens on a phone, and always shows beside the text on a wide screen. */
const contents = (html) => `<nav class="contents" aria-label="On this page">
          <details>
            <summary>On this page</summary>
            <ul>
              ${[...html.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)].map(([, id, title]) => `<li><a href="#${id}">${title}</a></li>`).join("\n              ")}
            </ul>
          </details>
        </nav>`;

/** Lets the docs be short of whole sections while they are being written (PLX-1948). Then take it out. */
export const draft = true;

/** A page of public/ with the parts nobody types put in it. Every page has the first three. */
function whole(name) {
  const path = name === "index.html" ? "/" : name === "404.html" ? undefined : `/${name.slice(0, -5)}`;
  let html = readFileSync(join(here, "public", name), "utf8");
  const parts = { head, header: header(path), footer: footer(path), contents: contents(html), notices };
  for (const [part, text] of Object.entries(parts)) {
    const [start, end] = [`<!--${part}-->`, `<!--/${part}-->`];
    const [from, to] = [html.indexOf(start), html.indexOf(end)];
    if (from < 0 && (part === "contents" || part === "notices")) continue;
    if (from < 0 || to < from) throw new Error(`${name} has no place for the ${part}: ${start}${end}`);
    html = html.slice(0, from + start.length) + text + html.slice(to);
  }
  return html;
}

/** What each file in public/ should hold. */
export async function bundle() {
  const out = docs(undefined, { draft });
  for (const name of readdirSync(join(here, "public"))) if (name.endsWith(".html") && name !== "docs.html") out[name] = whole(name);
  for (const name of ["site", "read", "home", "docs", "stage"]) {
    const { outputFiles } = await build({
      absWorkingDir: here,
      entryPoints: [`src/${name}.js`],
      bundle: true,
      external: ["./stage.js"],
      format: "esm",
      target: "es2022",
      minify: true,
      legalComments: "none",
      banner: name === "stage" ? { js: LICENSE } : {},
      write: false,
    });
    out[`${name}.js`] = outputFiles[0].text;
  }
  out["licenses.txt"] = `What this website has from other projects.\n\n${NOTICES.map((parts) => `${parts[0]}\n${parts.slice(1).filter(Boolean).join("\n\n")}`).join("\n\n\n")}\n`;
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let out;
  try {
    out = await bundle();
  } catch (error) {
    if (!error.problems) throw error;
    console.error(error.message);
    process.exit(1);
  }
  const old = join(here, "public/docs"); // it may have pages whose text is gone
  if (existsSync(old)) rmSync(old, { recursive: true });
  for (const [name, text] of Object.entries(out)) {
    mkdirSync(dirname(join(here, "public", name)), { recursive: true });
    writeFileSync(join(here, "public", name), text);
    if (!/^docs\/.*html$/.test(name)) console.log(`${name}: ${Math.round(text.length / 1024)} KB`);
  }
}
