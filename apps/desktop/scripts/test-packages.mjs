// Vitest's global setup (vite.config.ts): bundles the packages the component tests load in hundreds
// of small files. Each test file runs in a process of its own, and each of those read about 1,200
// package files, 467 of them happy-dom's, which took longer than most of the tests (PLX-1883). It's
// the same code: test-packages-hook.mjs points each package at its bundle.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite/rolldown";

const out = fileURLToPath(new URL("../node_modules/.vite/test-packages/", import.meta.url));

// Only packages with many files. One that's missing here still works, loaded file by file.
const packages = [
  "@tiptap/extension-blockquote",
  "@tiptap/extension-bold",
  "@tiptap/extension-code",
  "@tiptap/extension-code-block",
  "@tiptap/extension-document",
  "@tiptap/extension-hard-break",
  "@tiptap/extension-heading",
  "@tiptap/extension-italic",
  "@tiptap/extension-list",
  "@tiptap/extension-paragraph",
  "@tiptap/extension-strike",
  "@tiptap/extension-text",
  "@tiptap/extensions",
  "@tiptap/pm/model",
  "@tiptap/pm/state",
  "@tiptap/react",
  "happy-dom",
  "lowlight",
  "lucide-react",
  "prosemirror-markdown",
  "react-i18next",
  "react-markdown",
  "react-native-enriched-markdown/lib/module/index.web.js",
  "rehype-highlight",
  "remark-gfm",
  "remark-math",
  "remark-parse",
  "unified",
];

// Leaves a file that's already right alone, and replaces any other in one go, since another test run
// may be reading it.
function save(file, text) {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  writeFileSync(`${file}.${process.pid}`, text);
  renameSync(`${file}.${process.pid}`, file);
}

export async function setup() {
  const { output } = await build({
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    input: Object.fromEntries(packages.map((name) => [name.replaceAll("/", "_"), name])),
    platform: "node",
    // The conditions Vitest starts its test processes with, so these are the files Node would pick.
    resolve: { conditionNames: ["node", "development", "module-sync"], mainFields: ["main"] },
    // A second copy of either would have its own state.
    external: [/^react(-dom)?(\/|$)/, "i18next"],
    treeshake: false,
    output: {
      dir: out,
      format: "esm",
      // So a failed test prints the names and the package files it would without the bundles.
      keepNames: true,
      sourcemap: true,
      entryFileNames: "[name].js",
      chunkFileNames: "[name].js",
    },
    logLevel: "silent",
    write: false,
  });
  mkdirSync(out, { recursive: true });
  for (const file of output) save(path.join(out, file.fileName), file.code ?? file.source);
  // Each package's file, as Node resolves it, and its bundle.
  const urls = output
    .filter((file) => file.isEntry)
    .map((file) => [file.facadeModuleId, path.join(out, file.fileName)])
    .map((files) => files.map((file) => pathToFileURL(file).href));
  save(path.join(out, "urls.json"), JSON.stringify(Object.fromEntries(urls), null, 2));
}
