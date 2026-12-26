// Loaded into every test process before anything else (`execArgv` in vite.config.ts): where Node
// would load a package that test-packages.mjs bundled, it loads the bundle.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const urls = JSON.parse(
  readFileSync(new URL("../node_modules/.vite/test-packages/urls.json", import.meta.url), "utf8"),
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const url = urls[resolved.url];
    return url ? { ...resolved, url, format: "module" } : resolved;
  },
});
