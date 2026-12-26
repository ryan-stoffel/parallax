import { createHash } from "node:crypto";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite-plus";
import type { PackUserConfig } from "vite-plus/pack";
import { prepareModel } from "./scripts/voice-assets.mjs";
import {
  buildProblems,
  HOSTED_BUILDS,
  hostedCsp,
  isHostedBuildName,
  type HostedBuildName,
} from "./src/renderer/hosted/builds";

// The renderer's Content Security Policy, set as a <meta> tag so it applies
// alike under the dev server and the built app's app:// scheme (appScheme.ts).
// Inline styles are allowed: xterm.js (SignInTerminal) sizes and colors its
// rows with <style> tags it writes, as Vite's dev server does. Scripts stay
// 'self', except for React Refresh's inline preamble in dev, and may compile
// WebAssembly, which the Device view's 3D models decode their meshes with
// (PLX-886). The dev server's
// HMR websocket is same-origin, so 'self'. Images may be data: URLs, which is
// how a message's images show (PLX-193), or any https one, which a pull request's
// description and comments show wherever it's hosted (PLX-517, PLX-1060). Agent Markdown never
// requests a remote image (AgentChat.tsx's `resolveImageSource`), only images in its thread's
// folder (PLX-834). blob: is those, and the images and videos an agent presented (PLX-785), made
// from bytes plxd read.
// Open VSX, and the host its downloads redirect to, is where Settings > Appearance searches for
// and downloads color themes, with their icons. connect-src blob: is the textures in the Device
// panel's 3D models, which three.js decodes by fetching blob: URLs it makes (PLX-886).
const csp = (dev: boolean) =>
  [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${dev ? " 'unsafe-inline'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // KaTeX's fonts, which Vite inlines as data: URLs when small.
    "font-src 'self' data:",
    // crx: is the side panel browser's extension icons (Extensions.tsx).
    "img-src 'self' data: blob: crx: https:",
    "connect-src 'self' blob: https://open-vsx.org https://openvsx.eclipsecontent.org",
    // html_render pages (PLX-639) and presented HTML files (PLX-1484), which main serves with a
    // policy of their own, and browser recordings. plx-file: is presented files, such as videos,
    // which main streams from their host (PLX-836).
    "frame-src plx-render: plx-file:",
    "media-src plx-render: plx-file: blob:",
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");

const cspMeta: Plugin = {
  name: "parallax-csp",
  transformIndexHtml: (_html, ctx) => [
    {
      tag: "meta",
      attrs: { "http-equiv": "Content-Security-Policy", content: csp(ctx.server !== undefined) },
      injectTo: "head-prepend",
    },
  ],
};

// The hosted browser client (0108): `PARALLAX_HOSTED=production` or `staging` builds hosted.html
// and guest.html alone, for that build's origin, into web/dist or web/dist-staging
// (scripts/build-hosted.mjs).
const hostedName = process.env["PARALLAX_HOSTED"];
if (hostedName !== undefined && !isHostedBuildName(hostedName))
  throw new Error(
    `PARALLAX_HOSTED is ${hostedName}, not one of ${Object.keys(HOSTED_BUILDS).join(", ")}`,
  );
const hostedOut = (name: HostedBuildName) =>
  fileURLToPath(
    new URL(`../../web/${name === "production" ? "dist" : `dist-${name}`}`, import.meta.url),
  );

/**
 * The hosted build's pages: 0108's policy as their CSP meta tag, and on guest.html a tag for the
 * transcript's chunk, then, once the files are written, hosted.html renamed index.html for the
 * Worker, Subresource Integrity on both pages' tags from the files as written, and the build failed
 * by any of `buildProblems`.
 */
function hostedPage(name: HostedBuildName): Plugin {
  const build = HOSTED_BUILDS[name];
  const out = hostedOut(name);
  const modules: string[] = [];
  return {
    name: "parallax-hosted",
    transformIndexHtml(_html, { filename, bundle }) {
      const tags: HtmlTagDescriptor[] = [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: hostedCsp(build) },
          injectTo: "head-prepend",
        },
      ];
      if (!bundle || path.basename(filename) !== "guest.html") return tags;
      // GuestPage.tsx loads the transcript's chunk once Open shows. The tag starts its download
      // early, behind what Open needs, and holds its hash, which GuestPage waits on.
      const chat = Object.values(bundle).find(
        (file) =>
          file.type === "chunk" &&
          file.moduleIds.some((id) => /[\\/]renderer[\\/]AgentChat\.tsx$/.test(id)),
      );
      if (!chat) this.error("no chunk holds AgentChat.tsx, which guest.html preloads");
      tags.push({
        tag: "link",
        attrs: {
          rel: "modulepreload",
          fetchpriority: "low",
          crossorigin: true,
          href: `/${chat.fileName}`,
        },
        injectTo: "head",
      });
      return tags;
    },
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle))
        if (file.type === "chunk") modules.push(...file.moduleIds);
    },
    writeBundle() {
      renameSync(path.join(out, "hosted.html"), path.join(out, "index.html"));
      // index.html, and guest.html, a guest link's page, which the Worker serves at `/g` (PLX-1622).
      const html = ["index.html", "guest.html"]
        .map((name) => {
          const page = path.join(out, name);
          const html = readFileSync(page, "utf8").replace(
            /<(script|link)\b([^>]*?)\s(src|href)="(\/[^"]+)"/g,
            (_tag, element: string, before: string, attribute: string, url: string) => {
              const bytes = readFileSync(path.join(out, url));
              const integrity = `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
              return `<${element}${before} ${attribute}="${url}" integrity="${integrity}"`;
            },
          );
          writeFileSync(page, html);
          return html;
        })
        .join("\n");
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(html|js|css|json|svg|txt)$/.test(entry.name))
        .map((entry) => {
          const file = path.join(entry.parentPath, entry.name);
          return { name: path.relative(out, file), text: readFileSync(file, "utf8") };
        });
      const problems = buildProblems(name, { modules, files, html });
      if (problems.length)
        this.error(`The ${name} hosted build mustn't ship: ${problems.join("; ")}`);
    },
  };
}

// Main and preload are separate CommonJS bundles: a sandboxed preload must be
// one self-contained file. Every dependency is inlined except Electron itself,
// so the packaged app needs nothing from node_modules (PLX-66).
const external = ["electron"];
const electronBundle = (name: "main" | "preload"): PackUserConfig => ({
  entry: {
    [name]: `src/${name}/${name}.ts`,
    // The browser's own preloads: extensions' `browser` namespace pointed at the filled-in
    // `chrome` (extensionBrowser.ts), and the Chrome Web Store's install calls (webStore.ts).
    ...(name === "preload" && {
      extensionBrowser: "src/preload/extensionBrowser.ts",
      webStore: "src/preload/webStore.ts",
    }),
  },
  // electron-chrome-extensions finds its preload for extensions' pages beside the bundle that
  // inlines it, since the packaged app has no node_modules (extensions.ts).
  ...(name === "main" && {
    copy: ["node_modules/electron-chrome-extensions/dist/chrome-extension-api.preload.js"],
  }),
  outDir: `dist/${name}`,
  format: "cjs",
  platform: "node",
  sourcemap: true,
  minify: true,
  deps: {
    neverBundle: external,
    alwaysBundle: (id) => !external.includes(id) && !id.startsWith("node:"),
  },
});

export default defineConfig({
  // Renderer (`vp dev`, `vp build`). The hosted build's pages sit at `/` and `/oauth/callback`, so
  // its files load from the origin's root.
  root: "src/renderer",
  base: hostedName ? "/" : "./",
  plugins: [
    react(),
    tailwindcss(),
    hostedName ? hostedPage(hostedName) : cspMeta,
    // No test uses the voice model, and check-app runs the tests beside the build, which gets it too
    // (PLX-1820).
    !process.env["VITEST"] && { name: "parallax-voice-assets", buildStart: prepareModel },
  ],
  // Only the build PARALLAX_HOSTED names: its relay, Clerk instance, and OAuth client id.
  ...(hostedName && { define: { __PARALLAX_HOSTED__: JSON.stringify(HOSTED_BUILDS[hostedName]) } }),
  // The tests load en.json as one JSON.parse call, not a module with an export per string and a
  // source map, which all of them loaded (PLX-1883).
  ...(process.env["VITEST"] && { json: { namedExports: false, stringify: true } }),
  optimizeDeps: { exclude: ["cactus-needle"] },
  build: {
    outDir: hostedName ? hostedOut(hostedName) : "../../dist/renderer",
    emptyOutDir: true,
    // The composer uses prosemirror-markdown's serializer only. Its module also builds a parser
    // on markdown-it at load, which marking these calls pure and markdown-it side-effect free
    // leaves out (109 KB). Other modules keep their package.json `sideEffects`.
    rolldownOptions: {
      // The app, and the web client plxd serves (web.html, PLX-651), which loads the same chunks.
      // The hosted client builds alone, with its guest link page (guest.html, PLX-1622).
      input: hostedName
        ? {
            hosted: fileURLToPath(new URL("src/renderer/hosted.html", import.meta.url)),
            guest: fileURLToPath(new URL("src/renderer/guest.html", import.meta.url)),
          }
        : {
            index: fileURLToPath(new URL("src/renderer/index.html", import.meta.url)),
            web: fileURLToPath(new URL("src/renderer/web.html", import.meta.url)),
          },
      treeshake: {
        manualPureFunctions: ["MarkdownIt", "MarkdownParser", "Schema"],
        moduleSideEffects: (id) => (/[\\/]markdown-it[\\/]/.test(id) ? false : undefined),
      },
    },
  },

  // Main process and preload (`vp pack`).
  pack: [electronBundle("main"), electronBundle("preload")],

  // `vp check`. Oxlint and Oxfmt skip what .gitignore lists. The generated
  // protocol types keep the generator's formatting, but are still linted and
  // type-checked.
  lint: { options: { typeAware: true, typeCheck: true } },
  fmt: { ignorePatterns: ["src/protocol/generated/**", "src/renderer/settings/*.generated.json"] },
  test: {
    root: ".",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    // English, so tests read the strings as the code writes them, plurals included.
    setupFiles: ["src/i18n/testSetup.ts", ...(process.env["CI"] ? ["scripts/test-waits.mjs"] : [])],
    // Packages with many small files are bundled once per run, and every test process loads the
    // bundles (PLX-1883).
    globalSetup: ["scripts/test-packages.mjs"],
    execArgv: ["--import", new URL("scripts/test-packages-hook.mjs", import.meta.url).href],
    // CI launches the app beside the tests (check-app), which on a Mac can hold one up for seconds. A
    // limit is only there to catch a hang, so there a test gets 10 s instead of 5, and a wait 5
    // instead of 1. test-waits.mjs, above, is that for `vi.waitFor` (PLX-1883).
    ...(process.env["CI"] && { testTimeout: 10_000, expect: { poll: { timeout: 5_000 } } }),
    // Loaded in Node, Electron's package only gives its binary's path, and downloads the binary
    // first if it's missing. With a path set it doesn't (PLX-1883).
    env: { ELECTRON_OVERRIDE_DIST_PATH: "unused" },
    server: {
      deps: {
        // Its ES modules import each other without file extensions, which only a bundler resolves,
        // so tests bundle it too (browserTheme.ts).
        inline: ["@material/material-color-utilities"],
        // The same goes for this one, which test-packages.mjs bundles, so Vitest leaves it alone.
        external: [/react-native-enriched-markdown/],
      },
    },
    // Enriched Markdown's web build is what the app bundles, by its `browser` field, which Node's
    // resolution in tests skips.
    alias: {
      "react-native-enriched-markdown": fileURLToPath(
        import.meta.resolve("react-native-enriched-markdown/lib/module/index.web.js"),
      ),
    },
  },
});
