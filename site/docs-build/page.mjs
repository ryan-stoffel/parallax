// What a docs page is laid out in: the sidebar, the page's own contents, and the pages before and after.
import { escape } from "./markdown.mjs";
import { footer, head, header } from "../parts.mjs";

const EDIT = "https://github.com/ryan-stoffel/parallax/edit/develop/site/docs";

const icon = (d) =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const GLASS = icon("M16.2 16.2L21 21M18.5 10.75a7.75 7.75 0 1 1-15.5 0a7.75 7.75 0 0 1 15.5 0z");
const ROWS = icon("M4 7h16M4 12h10M4 17h16");
const NEXT = icon("M5 12h14M13 6l6 6l-6 6");
const BACK = icon("M19 12H5M11 6l-6 6l6 6");
const PEN = icon("M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z");

/** A page's name where its section is already named, and where it isn't. */
export const short = (page) => (page.title === page.section.title ? "Overview" : page.title);

/**
 * Marks each `you@host` in the text of `html`. Without the mark, Cloudflare writes "[email protected]" there,
 * with a script to undo it, which the CSP blocks.
 */
const keepAddresses = (html) =>
  html.replace(/>[^<]+/g, (text) => text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g, (address) => `<!--email_off-->${address}<!--/email_off-->`));

/** The whole document. `path` is its address, and `body` what goes between the header and the footer. */
export const shell = ({ path, title, description, name, body }) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escape(title)}</title>
    <meta name="description" content="${escape(description)}">
    ${head(path)}
    <link rel="stylesheet" href="/assets/css/text.css">
    <link rel="stylesheet" href="/assets/css/docs.css">
    <script type="module" src="/assets/docs.js"></script>
  </head>
  <body class="${name}">
    ${header(path)}

    ${keepAddresses(body)}

    ${footer(path)}
  </body>
</html>
`;

/** Every section and its pages. The one the reader is in is open. */
const tree = (groups, page) => groups.map(({ title, sections }) => `
        <p class="group">${escape(title)}</p>
        <ul>${sections.map((section) => `
          <li><details${section === page.section ? " open" : ""}><summary>${escape(section.title)}</summary>
            <ul>${section.pages.map((other) => `<li><a href="${other.url}"${other === page ? ' aria-current="page"' : ""}>${escape(short(other))}</a></li>`).join("")}</ul>
          </details></li>`).join("")}
        </ul>`).join("");

/** The page's own headings: the list that text.css and src/read.js have for every long page. */
const contents = (page) => `
          <nav class="contents" aria-label="On this page">
            <p aria-hidden="true">On this page</p>
            <details><summary>On this page</summary>
              <ul>${page.headings.map(({ level, id, text }) => `<li${level === 3 ? ' class="in"' : ""}><a href="#${id}">${escape(text)}</a></li>`).join("")}</ul>
            </details>
          </nav>`;

const turn = (page, way, inner) => page ? `
          <a class="turn ${way}" href="${page.url}" rel="${way}"><span><small>${inner}</small><b>${escape(page.title)}</b></span></a>` : "";

export function layout({ page, groups, before, after }) {
  const { section } = page;
  const [first] = section.pages;
  return shell({
    path: page.url,
    title: `${page.title}${page.title === section.title ? "" : ` · ${section.title}`} · Parallax docs`,
    description: page.description,
    name: "docs",
    body: `<div class="bar">
      <button class="key-button" type="button" popovertarget="pages">${ROWS}<span>All pages</span></button>
      <button class="key-button" type="button" data-search hidden>${GLASS}<span>Search</span></button>
    </div>

    <div class="frame">
      <nav class="pages" id="pages" aria-label="Documentation" popover>
        <button class="key-button seek" type="button" data-search hidden>${GLASS}<span>Search the docs</span><kbd>/</kbd></button>
        <button class="key-button away" type="button" popovertarget="pages" popovertargetaction="hide">Close</button>
        <div class="tree">
        <p class="up"><a href="/docs">Docs home</a></p>${tree(groups, page)}
        </div>
      </nav>

      <main id="main" tabindex="-1">
        <article>
          <div>
            <p class="where"><a href="/docs">Docs</a><span aria-hidden="true">/</span>${page === first ? `<span>${escape(section.title)}</span>` : `<a href="${first.url}">${escape(section.title)}</a>`}</p>
            <h1>${escape(page.title)}</h1>
            <p class="lead">${escape(page.description)}</p>
          </div>${page.headings.length > 1 ? contents(page) : ""}
          <div class="text prose">
${page.html}
          </div>
          <p class="edit"><a href="${EDIT}/${page.file}">${PEN}Edit this page on GitHub</a></p>
        </article>
        <nav class="turns" aria-label="Previous and next page">${turn(before, "prev", `${BACK}Previous`)}${turn(after, "next", `Next${NEXT}`)}
        </nav>
      </main>
    </div>`,
  });
}
