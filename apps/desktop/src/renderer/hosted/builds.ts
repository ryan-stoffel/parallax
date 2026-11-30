// The hosted browser client's two builds (0108): production for app.parallax.codes and staging for
// parallax-web-staging. vite.config.ts picks one by PARALLAX_HOSTED and puts only that one in the
// bundle as `__PARALLAX_HOSTED__`, so neither carries the other's OAuth client id. Nothing the page
// runs imports this file: the table here holds both.

/** Where one build of the hosted client is served, and what it reaches. */
export interface HostedBuild {
  /** The client's own origin. */
  origin: string;
  /** Parallax Relay, for host lists and tickets with `fetch`, and streams over `wss:`. */
  relay: string;
  /** The Clerk instance whose OAuth application signs the client in. */
  clerk: string;
  /** That application's client id: public, with PKCE and no secret. */
  clientId: string;
}

export const HOSTED_BUILDS = {
  production: {
    origin: "https://app.parallax.codes",
    relay: "https://relay.parallax.codes",
    clerk: "https://clerk.parallax.codes",
    clientId: "0WKpwzdJpSLpzrrw",
  },
  // The relay's staging Worker and Clerk's development instance, with its own OAuth application
  // there, so staging never holds a production token.
  staging: {
    origin: "https://parallax-web-staging.stoffel-thomas-ryan.workers.dev",
    relay: "https://parallax-relay-staging.stoffel-thomas-ryan.workers.dev",
    clerk: "https://adjusted-mastodon-8705.clerk.accounts.dev",
    clientId: "ogA2kPLnrMcCNsws",
  },
} as const satisfies Record<string, HostedBuild>;

export type HostedBuildName = keyof typeof HOSTED_BUILDS;

export const isHostedBuildName = (name: string | undefined): name is HostedBuildName =>
  name !== undefined && Object.hasOwn(HOSTED_BUILDS, name);

/**
 * The build's Content Security Policy, exactly 0108's, with the build's own relay and Clerk hosts.
 * The Worker sends it as a header too (PLX-1621). The meta tag can't hold `frame-ancestors`, which
 * browsers ignore there, so the page also refuses to run in a frame (hosted.ts).
 */
export function hostedCsp({ relay, clerk }: HostedBuild): string {
  const relayHost = new URL(relay).host;
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    // No <style> elements: the renderer's run-time CSS is in adopted stylesheets (styleSheets.ts).
    // Style attributes stay, for KaTeX's and Pele's markup and xterm.js's 24-bit colors.
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "manifest-src 'self'",
    `connect-src 'self' blob: https://${relayHost} wss://${relayHost} ${clerk}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

/** What a finished build holds, for `buildProblems`. */
export interface BuiltClient {
  /** Every module in the bundle, by id. */
  modules: string[];
  /** Every file written, by name, with its text. */
  files: { name: string; text: string }[];
  /** The page itself. */
  html: string;
}

/**
 * Why build `name` mustn't ship, if anything: a module from Clerk's SDK, which would load code from
 * Clerk at run time (0108), a script or stylesheet tag outside the client's own origin or inline,
 * or another build's OAuth client id, Clerk host, or relay host anywhere in its files. Empty when
 * it may.
 */
export function buildProblems(name: HostedBuildName, built: BuiltClient): string[] {
  const problems: string[] = [];
  for (const id of built.modules)
    if (/(^|[\\/])@clerk[\\/]/.test(id)) problems.push(`it bundles Clerk's SDK: ${id}`);
  for (const [other, build] of Object.entries(HOSTED_BUILDS)) {
    if (other === name) continue;
    const marks = {
      "OAuth client id": build.clientId,
      "Clerk host": new URL(build.clerk).host,
      "relay host": new URL(build.relay).host,
    };
    for (const file of built.files)
      for (const [what, mark] of Object.entries(marks))
        if (file.text.includes(mark))
          problems.push(`${file.name} holds the ${other} build's ${what}`);
  }
  const urls: string[] = [];
  for (const [, attributes, body] of built.html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
  )) {
    const src = /\bsrc\s*=\s*"([^"]*)"/i.exec(attributes!)?.[1];
    if (src !== undefined) urls.push(src);
    else if (body!.trim()) problems.push("the page has an inline script");
  }
  for (const [, attributes] of built.html.matchAll(/<link\b([^>]*)>/gi)) {
    const href = /\bhref\s*=\s*"([^"]*)"/i.exec(attributes!)?.[1];
    if (href !== undefined) urls.push(href);
  }
  // Same-origin paths only: no scheme, no `//host`, no `data:` or `blob:`.
  for (const url of urls)
    if (!/^\/(?!\/)/.test(url)) problems.push(`the page loads ${url}, outside its own origin`);
  return problems;
}
