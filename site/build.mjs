// Writes what public/ has that nobody types: the scripts from src/, the documentation from docs/, the
// files from assets/, and in each other page the parts all pages share (parts.mjs). The scripts are
// site.js, which every page runs, read.js, for the long pages, home.js, which decides whether the home page
// draws, docs.js, which has the docs' search, and stage.js, which draws, with three.js and each scene in
// files that it brings in as it needs them. `node build.mjs` writes them, and the tests build them again to
// catch one that is out of date. esbuild is the one wrangler brings.
//
// Everything a page loads goes to public/assets with a hash of what it holds in its name, such as
// hero.1a2b3c4d.webp, so that a browser can keep it for good (public/_headers) and never uses an old one with a
// new page. Pages, styles, and parts are written with the plain name, /assets/art/hero.webp, and the build
// puts the hash in, or the new one where there is an old one. A name that isn't there stops the build.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { docs } from "./docs-build/docs.mjs";
import { footer, head, header } from "./parts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { build, transform } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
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

const HASH = "[A-Za-z0-9]{8}";
const PLACE = new RegExp(`/assets/([\\w./-]+?)(?:\\.${HASH})?\\.(\\w+)(?=["')\\s])`, "g");
/** `text` with the address each of its files has now, as `at` gives it for the plain name. */
const placed = (text, at) => text.replace(PLACE, (_, name, type) => at(`${name}.${type}`));

/** Files by their plain name, each to be written where its hash says. */
class Shelf {
  out = {};
  #at = {};
  at = (name) => {
    if (!this.#at[name]) throw new Error(`there is no /assets/${name}`);
    return this.#at[name];
  };
  add(name, body) {
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 8);
    this.keep(name, name.replace(/(?=\.\w+$)/, `.${hash}`), body);
  }
  /** One that has its hash already. */
  keep(name, path, body) {
    this.out[`assets/${path}`] = body;
    this.#at[name] = `/assets/${path}`;
  }
  /** The addresses of the files in a folder, by the last part of their names. */
  table = (folder) => Object.fromEntries(Object.entries(this.#at).filter(([name]) => name.startsWith(`${folder}/`)).map(([name, path]) => [name.slice(folder.length + 1), path]));
}

/** The pictures, models, font, and styles, from assets/. */
async function shelve(shelf) {
  const all = readdirSync(join(here, "assets"), { recursive: true }).map((name) => name.replaceAll("\\", "/")).filter((name) => /\.\w+$/.test(name)).sort();
  for (const name of all.filter((name) => !name.endsWith(".css"))) shelf.add(name, readFileSync(join(here, "assets", name)));
  for (const name of all.filter((name) => name.endsWith(".css"))) {
    const { code } = await transform(readFileSync(join(here, "assets", name), "utf8"), { loader: "css", minify: true });
    shelf.add(name, placed(code, shelf.at));
  }
}

/** Puts the build's own tables in the place of src/files.js's. */
export const knowing = (tables) => ({
  name: "files",
  setup: ({ onLoad }) => onLoad({ filter: /[\\/]src[\\/]files\.js$/ }, () => ({ contents: Object.entries(tables).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`).join("\n") })),
});

/** The scripts. stage.js goes first, since the ones that bring it in need its address. */
async function scripts(shelf) {
  const make = async (name, tables, more) => {
    const { outputFiles, metafile } = await build({
      absWorkingDir: here,
      entryPoints: [`src/${name}.js`],
      bundle: true,
      format: "esm",
      target: "es2022",
      minify: true,
      legalComments: "none",
      outdir: "public/assets",
      entryNames: "[name].[hash]",
      chunkNames: "[name].[hash]",
      plugins: [knowing(tables)],
      metafile: true,
      write: false,
      ...more,
    });
    const outputs = Object.fromEntries(Object.entries(metafile.outputs).map(([path, output]) => [path.replace("public/assets/", ""), output]));
    for (const { path, text } of outputFiles) {
      const file = path.split(/[\\/]/).at(-1);
      const from = outputs[file].entryPoint;
      shelf.keep(from ? from.slice(4) : file, file, text);
    }
    return outputs;
  };
  const files = { ...shelf.table("models"), ...shelf.table("screens") };
  const outputs = await make("stage", { files, code: {} }, { splitting: true, banner: { js: LICENSE } });
  /** A script and every one it brings in as it loads. */
  const chain = (source) => {
    const all = new Set([Object.keys(outputs).find((file) => outputs[file].entryPoint === `src/${source}`)]);
    for (const file of all) for (const { path, kind } of outputs[file].imports) if (kind === "import-statement") all.add(path.replace("public/assets/", ""));
    return [...all].map((file) => `/assets/${file}`);
  };
  const [stage, ...others] = chain("stage.js");
  const scenes = readFileSync(join(here, "src/scenes.js"), "utf8").matchAll(/at: "(#\w+)",.*import\("\.\/(\w+\.js)"\)/g);
  const code = { stage, others, scenes: Object.fromEntries([...scenes].map(([, at, source]) => [at, chain(source).filter((path) => path !== stage && !others.includes(path))])) };
  const first = (...all) => ({ files: shelf.table("models"), code: { ...code, scenes: Object.fromEntries(all.map((at) => [at, code.scenes[at]])) } });
  await make("home", first("#keys", "#cable"));
  await make("docs", { ...first("#deck"), files: { ...shelf.table("models"), "search.json": shelf.at("search.json") } });
  for (const name of ["site", "read"]) await make(name, {});
}

/** A page of public/ with the parts nobody types put in it. Every page has the first three. */
function whole(name) {
  const path = name === "index.html" ? "/" : name === "404.html" ? undefined : `/${name.slice(0, -5)}`;
  let html = readFileSync(join(here, "public", name), "utf8");
  const parts = { head: head(path), header: header(path), footer: footer(path), contents: contents(html), notices };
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
  const { "docs/search.json": index, ...out } = docs();
  for (const name of readdirSync(join(here, "public"))) if (name.endsWith(".html") && name !== "docs.html") out[name] = whole(name);
  const shelf = new Shelf();
  shelf.add("search.json", index);
  await shelve(shelf);
  await scripts(shelf);
  for (const name of Object.keys(out)) out[name] = placed(out[name], shelf.at);
  Object.assign(out, shelf.out);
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
  // They may have pages whose text is gone, and files that have another address now.
  for (const old of ["docs", "assets"]) if (existsSync(join(here, "public", old))) rmSync(join(here, "public", old), { recursive: true });
  for (const [name, text] of Object.entries(out)) {
    mkdirSync(dirname(join(here, "public", name)), { recursive: true });
    writeFileSync(join(here, "public", name), text);
    if (!/^docs\/|\.(webp|avif)$/.test(name)) console.log(`${name}: ${Math.round(text.length / 1024)} KB`);
  }
}
