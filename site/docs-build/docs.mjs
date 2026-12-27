// Builds the documentation: site/docs/<section>/*.md into public/docs.html, public/docs/, and the file
// the search reads. It reports every problem it finds at once, and then writes nothing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "./home.mjs";
import { parse } from "./markdown.mjs";
import { layout } from "./page.mjs";
import { FILES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));

/** The sidebar: every section, in order, in four groups. */
export const GROUPS = [
  { title: "The basics", sections: ["start", "threads", "providers", "settings"] },
  { title: "Bigger jobs", sections: ["orchestrators", "automation", "git", "agent-tools"] },
  { title: "Your devices", sections: ["computers", "phone-and-browser", "terminal", "security"] },
  { title: "Look it up", sections: ["reference", "help"] },
];
const ORDER = GROUPS.flatMap(({ sections }) => sections);

export class Broken extends Error {
  /** `out` is what could be made all the same, for looking at. */
  constructor(problems, out) {
    super(`The docs can't be built:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
    Object.assign(this, { problems, out });
  }
}

/**
 * The sections under `root`, each with its pages in the sidebar's order. A `draft` may be short of
 * sections.
 */
function read(root, problems, draft) {
  const attempt = (what) => {
    try {
      return what();
    } catch (error) {
      problems.push(error.message);
    }
  };
  const folders = (draft && !existsSync(root) ? [] : readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name));
  for (const name of folders) if (!ORDER.includes(name)) problems.push(`${name}/: not one of the sections in docs-build/docs.mjs`);
  return ORDER.flatMap((name) => {
    if (!folders.includes(name)) {
      if (!draft) problems.push(`${name}/: the section is missing`);
      return [];
    }
    const files = readdirSync(join(root, name)).filter((file) => file !== "section.json");
    const about = attempt(() => {
      const path = `${name}/section.json`;
      if (!existsSync(join(root, path))) throw new Error(`${path}: missing`);
      let json;
      try {
        json = JSON.parse(readFileSync(join(root, path), "utf8"));
      } catch (error) {
        throw new Error(`${path}: ${error.message}`);
      }
      for (const key of ["title", "summary"]) if (typeof json[key] !== "string" || !json[key].trim()) throw new Error(`${path}: no ${key}`);
      if (!Array.isArray(json.pages) || !json.pages.length) throw new Error(`${path}: no pages`);
      for (const slug of json.pages) if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error(`${path}: ${JSON.stringify(slug)} can't be an address`);
      return json;
    });
    if (!about) return [];
    if (about.pages[0] !== "index") problems.push(`${name}/section.json: index goes first, since /docs/${name} is the section's address`);
    about.pages.forEach((slug, i) => {
      if (about.pages.indexOf(slug) !== i) problems.push(`${name}/section.json: lists ${slug} twice`);
      if (!files.includes(`${slug}.md`)) problems.push(`${name}/section.json: lists ${slug}, and there is no ${slug}.md`);
    });
    for (const file of files) {
      if (!file.endsWith(".md")) problems.push(`${name}/${file}: only pages and section.json go in a section`);
      else if (!about.pages.includes(file.slice(0, -3))) problems.push(`${name}/${file}: section.json doesn't list it`);
    }
    const section = { name, title: about.title, summary: about.summary };
    section.pages = [...new Set(about.pages)].filter((slug) => files.includes(`${slug}.md`)).flatMap((slug) => {
      const file = `${name}/${slug}.md`;
      const page = attempt(() => parse(readFileSync(join(root, file), "utf8"), file));
      return page ? [{ ...page, section, url: slug === "index" ? `/docs/${name}` : `/docs/${name}/${slug}` }] : [];
    });
    return section.pages.length ? [section] : [];
  });
}

/** What is wrong with a link, if anything. `pages` gives a docs address's anchors. */
function wrong(to, from, pages) {
  if (/^(https:\/\/|mailto:)/.test(to)) return undefined;
  const [path, hash] = to.split("#");
  const address = path || from;
  let anchors = pages.get(address);
  if (!anchors && !/^\/docs(\/|$)/.test(address)) {
    const file = join(site, "public", address === "/" ? "index.html" : /\.\w+$/.test(address) ? address : `${address}.html`);
    if (!address.endsWith(".html") && existsSync(file)) anchors = new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id));
    else if (Object.keys(FILES).some((system) => address === `/download/${system}`)) anchors = new Set();
  }
  if (!anchors) return "goes to a page that isn't there";
  if (hash === undefined || anchors.has(hash)) return undefined;
  return `goes to a heading that isn't there. ${address} has ${[...anchors].map((id) => `#${id}`).join(" ") || "none"}`;
}

/** What the search reads. A page's parts are what comes before its first heading, and each heading's. */
const index = (pages) =>
  JSON.stringify({
    pages: pages.map(({ url, title, section }) => [url, title, section.title]),
    parts: pages.flatMap(({ parts, description }, i) => parts.map(({ id = "", heading = "", text }) => [i, id, heading, id ? text : `${description} ${text}`.trim()])),
  });

/**
 * Every file the docs are served from, by its path in public/. `root` holds the sections. Throws
 * Broken, with all that is wrong. A `draft` may be short of whole sections: links into those are let
 * through, and the home page leaves its own out.
 */
export function docs(root = join(site, "docs"), { draft = false } = {}) {
  const problems = [];
  const sections = read(root, problems, draft);
  const pages = sections.flatMap((section) => section.pages);
  if (draft && !pages.length && !problems.length) return {};
  const anchors = new Map(pages.map(({ url, headings }) => [url, new Set(headings.map(({ id }) => id))]));
  anchors.set("/docs", new Set());
  const missing = (to) => draft && ORDER.some((name) => !existsSync(join(root, name)) && `${to.split("#")[0]}/`.startsWith(`/docs/${name}/`));
  for (const { file, url, links } of pages)
    for (const { to, line } of links) {
      const why = wrong(to, url, anchors);
      if (why && !missing(to)) problems.push(`${file}:${line}: ${to} ${why}`);
    }
  const groups = GROUPS.map(({ title, sections: names }) => ({ title, sections: names.flatMap((name) => sections.filter((section) => section.name === name)) })).filter((group) => group.sections.length);
  const out = {};
  out["docs.html"] = home({ groups, pages, has: (to) => !missing(to) });
  pages.forEach((page, i) => (out[`${page.url.slice(1)}.html`] = layout({ page, groups, before: pages[i - 1], after: pages[i + 1] })));
  out["docs/search.json"] = index(pages);
  // The home page's own links, and what the layout adds.
  for (const [file, html] of Object.entries(out)) {
    if (!file.endsWith(".html")) continue;
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id);
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`${file}: #${id} is on the page twice`);
    if (file !== "docs.html") continue;
    for (const [, to] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      const why = to.startsWith("#") ? (ids.includes(to.slice(1)) ? undefined : "isn't on the page") : wrong(to, "/docs", anchors);
      if (why && !missing(to)) problems.push(`docs-build/home.mjs: ${to} ${why}`);
    }
  }
  if (problems.length) throw new Broken([...new Set(problems)], out);
  return out;
}
