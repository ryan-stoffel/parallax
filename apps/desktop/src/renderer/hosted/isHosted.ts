// Whether this page is the hosted browser client (0108). vite.config.ts defines
// `__PARALLAX_HOSTED__` only in the hosted build, so the desktop app and plxd's own web client,
// whose CSP allows GitHub's and Open VSX's hosts, see it undefined.

declare const __PARALLAX_HOSTED__: unknown;

/**
 * True in the hosted client, whose CSP takes no remote image or Open VSX (0108): the renderer
 * asks neither there.
 */
export const isHostedClient = () => typeof __PARALLAX_HOSTED__ !== "undefined";
