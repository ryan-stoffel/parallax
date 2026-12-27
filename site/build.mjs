// Writes what public/ has that nobody types: the scripts from src/, and in each page the parts all pages
// share (parts.mjs). The scripts are site.js, which every page runs, home.js, which decides whether the
// home page draws, and stage.js, which holds three.js and the scenes. `node build.mjs` writes them, and
// the tests build them again to catch one that is out of date. esbuild is the one wrangler brings.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { footer, head, header } from "./parts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
const LICENSE = "/*! three.js, MIT license. Its notice is at /licenses.txt */";

/** A page of public/ with the shared parts put in it. */
function whole(name) {
  const path = name === "index.html" ? "/" : name === "404.html" ? undefined : `/${name.slice(0, -5)}`;
  const parts = { head, header: header(path), footer: footer(path) };
  return Object.entries(parts).reduce(
    (html, [part, text]) => {
      const [start, end] = [`<!--${part}-->`, `<!--/${part}-->`];
      const [from, to] = [html.indexOf(start), html.indexOf(end)];
      if (from < 0 || to < from) throw new Error(`${name} has no place for the ${part}: ${start}${end}`);
      return html.slice(0, from + start.length) + text + html.slice(to);
    },
    readFileSync(join(here, "public", name), "utf8"),
  );
}

/** What each file in public/ should hold. */
export async function bundle() {
  const out = {};
  for (const name of readdirSync(join(here, "public"))) if (name.endsWith(".html")) out[name] = whole(name);
  for (const name of ["site", "home", "stage"]) {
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
  const notice = (path) => readFileSync(join(here, path), "utf8").trim();
  out["licenses.txt"] = `What the home page has from other projects.

three.js, which draws the models:

${notice("node_modules/three/LICENSE")}


The laptop's model. Dimensions from react-3d-mockups, MIT, Copyright (c) 2026 Ye Joo Park:

${notice("art/machines/LICENSE.react-3d-mockups")}


The letters on the laptop's keys are drawn from Inter, Copyright (c) 2016 The Inter Project Authors
(https://github.com/rsms/inter), under the SIL Open Font License 1.1 (https://openfontlicense.org).


Tux, the Linux penguin, is by Larry Ewing (lewing@isc.tamu.edu), made with The GIMP. The one-color
drawing of it is from Codicons, Copyright (c) Microsoft Corporation, under the Creative Commons
Attribution 4.0 International License (https://creativecommons.org/licenses/by/4.0/). It was changed: the
font's outline was turned into an SVG path, and resized.


The globe's land. Made with Natural Earth (https://www.naturalearthdata.com), which is in the public
domain.
`;
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  for (const [name, text] of Object.entries(await bundle())) {
    writeFileSync(join(here, "public", name), text);
    console.log(`${name}: ${Math.round(text.length / 1024)} KB`);
  }
