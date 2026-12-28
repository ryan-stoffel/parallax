// The parts every page of parallax.codes shares: what goes in its <head>, its header, and its footer.
// `node build.mjs` puts them in the pages in public/, between `<!--header-->` and `<!--/header-->` and
// the like. A page that something else builds calls these with its own address:
//
//   import { footer, head, header } from "./parts.mjs";
//   `<head>…${head("/docs/install")}…</head><body>${header("/docs/install")}<main id="main">…</main>${footer()}</body>`
//
// site.css styles them, and site.js (src/site.js) keeps the GitHub button's numbers.
const REPO = "https://github.com/ryan-stoffel/parallax";

/** The header's links. Each is a page, or the first page of a section. */
const LINKS = [
  ["/docs", "Docs"],
  ["/support", "Support"],
  ["/privacy", "Privacy"],
];

const icon = (paths, name = "i") => `<svg class="${name}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const GITHUB = icon('<path fill-rule="evenodd" d="M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z"/>', "i mark");
const STAR = icon('<path d="M12.0 1.2L14.9 8.6L22.8 9.1L16.8 14.1L18.7 21.8L12.0 17.6L5.3 21.8L7.2 14.1L1.2 9.1L9.1 8.6z"/>');
const FORK = icon('<path d="M6 7v1.5c0 3 2 4 6 4s6-1 6-4V7M12 12.5V18" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="6" cy="4.7" r="3.3"/><circle cx="18" cy="4.7" r="3.3"/><circle cx="12" cy="19.3" r="3.3"/>');

/**
 * Cloudflare's Web Analytics, which counts visits. Its token is public. `async` keeps the page's own scripts
 * from waiting for it, and without `"spa": false` it would count a jump to a heading as another page.
 * It runs only on parallax.codes: public/_headers has the CSP refuse it on staging and on a computer.
 */
export const VISITS = `<script async type="module" fetchpriority="low" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "ed747a91f318439d86ec75999bbd5847", "spa": false}'></script>`;
/**
 * Not on the account deletion page, since a visit there says something about a person, nor on the 404 page
 * (no path), whose address can be anything someone typed or pasted.
 */
export const visited = (path) => Boolean(path) && path !== "/delete-account";

/** What goes in the <head> of the page at `path`. */
export const head = (path) => `<meta name="theme-color" content="#000000">
    <link rel="icon" href="/mark.svg" type="image/svg+xml">
    <link rel="stylesheet" href="/assets/css/site.css">
    <script type="module" src="/assets/site.js"></script>${visited(path) ? `
    ${VISITS}` : ""}`;

/** Marks the link to the page at `path`, or to the section it is in. */
function here(href, path = "") {
  if (href === path) return ' aria-current="page"';
  return path.startsWith(`${href}/`) ? ' aria-current="true"' : "";
}

/** The way past the header, and the header. The page needs an element with the id `main`. */
export const header = (path) => `<a class="skip" href="#main">Skip to content</a>

    <header class="top">
      <a class="brand" href="/"><img src="/mark-dark.svg" alt="" width="24" height="24">Parallax</a>
      <nav id="menu" aria-label="Main" popover>
        ${LINKS.map(([href, name]) => `<a href="${href}"${here(href, path)}>${name}</a>`).join("\n        ")}
      </nav>
      <a class="pill dark github" href="${REPO}"><span>${GITHUB}<span class="name">GitHub</span><span class="sr" data-counts></span><span class="tally" aria-hidden="true" hidden><span data-count="stars">${STAR}<span class="flaps"></span></span><span data-count="forks">${FORK}<span class="flaps"></span></span></span></span></a>
      <button class="pill dark menu" type="button" popovertarget="menu" aria-label="Menu"><span><i></i><i></i></span></button>
    </header>`;

const COLUMNS = [
  ["Get it", [["/download", "Download"], [`${REPO}/releases`, "All releases"], [REPO, "Source"], ["/licenses", "Licenses"]]],
  ["Help", [["/docs", "Docs"], ["/support", "Support"], ["/docs/computers/connect", "Connect guide"], ["/docs/help/connect", "Troubleshooting"]]],
  ["Your data", [["/privacy", "Privacy"], ["/delete-account", "Delete account"]]],
];

const KEYS = `
      <div class="board-keys" id="board" aria-hidden="true">
        <picture><source media="(max-width: 760px)" srcset="/assets/art/board-slim.webp"><img class="still" src="/assets/art/board.webp" alt="" width="1600" height="861" loading="lazy"></picture>
        <span class="key" data-key="p"></span>
        <span class="key" data-key="l"></span>
        <span class="key" data-key="x"></span>
        <span class="key" data-key="enter"></span>
      </div>`;

/** The footer. The home page's has a line about its screens, and keys to type on. */
export const footer = (path, home = path === "/") => `<footer class="end">
      <div class="about">
        <a class="brand" href="/"><img src="/mark-dark.svg" alt="" width="24" height="24">Parallax</a>
        <p>Open source under Apache 2.0.</p>${home ? `
        <p>App screens show an upcoming version of Parallax. Some show sample data, others real threads.</p>` : ""}
        <p>Product names and logos belong to their owners, who don't endorse Parallax.</p>
      </div>
      <nav aria-label="Footer">
        ${COLUMNS.map(([title, links]) => `<div><h3>${title}</h3>
          ${links.map(([href, name]) => `<a href="${href}"${home && href === "/download" ? ' data-get="quietly"' : here(href, path)}>${name}</a>`).join("\n          ")}
        </div>`).join("\n        ")}
      </nav>${home ? KEYS : ""}
    </footer>`;
