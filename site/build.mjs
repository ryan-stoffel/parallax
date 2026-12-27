// Bundles src/ into the two scripts the site serves: home.js, which decides whether to draw, and
// stage.js, which holds three.js and the scenes. `node build.mjs` writes them, and the tests build
// them again to catch a bundle that is out of date. esbuild is the one wrangler brings.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("esbuild");
const LICENSE = "/*! three.js, MIT license. Its notice is at /licenses.txt */";

/** What each file in public/ should hold. */
export async function bundle() {
  const out = {};
  for (const name of ["home", "stage"]) {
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
