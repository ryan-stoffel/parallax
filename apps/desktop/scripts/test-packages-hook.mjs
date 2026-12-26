// Loaded into every test process before anything else (`execArgv` in vite.config.ts): where Node
// would load a package that test-packages.mjs bundled, it loads the bundle.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const urls = JSON.parse(
  readFileSync(new URL("../node_modules/.vite/test-packages/urls.json", import.meta.url), "utf8"),
);
const bundles = new Map(urls.bundles);
const bundleOf = new Map(
  urls.contents.flatMap(([bundle, files]) => files.map((file) => [file, bundle])),
);
const loaded = new Set();
const alone = new Map();
const short = (url) => url?.split("/node_modules/").at(-1);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const url = bundles.get(resolved.url) ?? resolved.url;
    // A package file loaded both by itself and in a bundle is there twice, each copy with its own
    // state. The tests may well pass like that, so this fails them.
    const bundle = bundleOf.get(url) ?? url;
    if (bundle === url) loaded.add(bundle);
    else if (!alone.has(bundle)) alone.set(bundle, [url, context.parentURL].map(short));
    if (loaded.has(bundle) && alone.has(bundle)) {
      const [file, importer] = alone.get(bundle);
      throw new Error(
        `Two copies of ${file}: one in a bundle, one imported by ${importer}. Add it, or the package that imports it, to the list in scripts/test-packages.mjs.`,
      );
    }
    return url === resolved.url ? resolved : { ...resolved, url, format: "module" };
  },
});
