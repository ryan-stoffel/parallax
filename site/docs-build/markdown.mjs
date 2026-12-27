// Turns a docs page's Markdown into HTML. It knows only what site/README.md lists, and refuses the rest
// with the file and line, so a page can't come out other than as its writer meant. All text is escaped.

export const LANGUAGES = ["sh", "powershell", "json", "toml", "text"];
const CALLOUTS = { NOTE: "Note", TIP: "Tip", WARNING: "Warning" };

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const escape = (text) => text.replace(/[&<>"]/g, (c) => ENTITIES[c]);
const NAMES = { amp: "&", lt: "<", gt: ">", quot: '"' };
/** The words of a piece of HTML that this file wrote. */
export const words = (html) =>
  html.replace(/<[^>]*>/g, "").replace(/&(\w+);/g, (_, name) => NAMES[name]).replace(/\s+/g, " ").trim();
/** A heading's address: lowercase, with hyphens for spaces and no other punctuation. */
export const anchor = (text) => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");

/** Where a link may go: a path or a heading on this site, an https page, or an email address. */
const PLACE = /^(?:\/(?![/\\])[\w./~-]*(?:#[\p{L}\p{N}_-]+)?|#[\p{L}\p{N}_-]+|https:\/\/[^\s\\@]+|mailto:[^\s\\?]+)$/u;

export class Refused extends Error {}

// ---- Code ---------------------------------------------------------------------------------------

const STRING = /"(?:\\.|[^"\\\n])*"|'[^'\n]*'/;
/** What is colored in each language: a class and a pattern, the first that matches wins. */
const TOKENS = {
  sh: [["c", /(?<=^|\s)#.*/m], ["s", STRING], ["v", /\$\{[^}]*\}|\$\w+/], ["k", /(?<=\s)--?[A-Za-z][\w-]*/]],
  powershell: [["c", /(?<=^|\s)#.*/m], ["s", STRING], ["v", /\$(?:env:)?\w+/], ["k", /(?<=\s)-[A-Za-z][\w-]*/]],
  json: [["k", /"(?:\\.|[^"\\\n])*"(?=\s*:)/], ["s", /"(?:\\.|[^"\\\n])*"/], ["v", /-?\b\d[\d.eE+-]*\b|\b(?:true|false|null)\b/]],
  toml: [["c", /(?<=^|\s)#.*/m], ["h", /^\s*\[.*\]\s*$/m], ["k", /^\s*[\w."-]+(?=\s*=)/m], ["s", STRING], ["v", /\b\d[\d_.:TZ-]*\b|\b(?:true|false)\b/]],
};

export function paint(code, language) {
  const kinds = TOKENS[language];
  if (!kinds) return escape(code);
  const all = new RegExp(kinds.map(([name, { source }]) => `(?<${name}>${source})`).join("|"), "gm");
  let out = "";
  let at = 0;
  for (const match of code.matchAll(all)) {
    const [name] = Object.entries(match.groups).find(([, text]) => text !== undefined);
    out += `${escape(code.slice(at, match.index))}<span class="t-${name}">${escape(match[0])}</span>`;
    at = match.index + match[0].length;
  }
  return out + escape(code.slice(at));
}

// ---- Text inside a block ------------------------------------------------------------------------

/** Where the code that `ticks` opened ends: at as many ticks, no more and no fewer. */
function ending(text, ticks, from) {
  for (const { 0: run, index } of text.slice(from).matchAll(/`+/g)) if (run === ticks) return from + index;
  return -1;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/** One paragraph's, heading's, or cell's text. `page.links` takes each link with its line. */
function inline(text, page, line) {
  const refuse = (why) => {
    throw new Refused(`${page.file}:${line}: ${why}`);
  };
  /** Where `mark` closes, from `from` on, stepping over code. */
  const closing = (mark, from) => {
    for (let i = from; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "`") {
        const [ticks] = text.slice(i).match(/^`+/);
        const end = ending(text, ticks, i + ticks.length);
        if (end > 0) i = end + ticks.length - 1;
      } else if (text.startsWith(mark, i) && i > from && !/\s/.test(text[i - 1])) {
        if (mark === "*" && text[i + 1] === "*") i++;
        else if (mark === "**" && text[i + 2] === "*") continue; // the first of three closes what is inside
        else if (mark !== "_" || !/[\p{L}\p{N}]/u.test(text[i + 1] ?? "")) return i;
      }
    }
    return -1;
  };
  let out = "";
  for (let i = 0; i < text.length; ) {
    const rest = text.slice(i);
    const c = text[i];
    if (c === "\\" && PUNCTUATION.test(text[i + 1] ?? "")) {
      out += escape(text[i + 1]);
      i += 2;
    } else if (c === "`") {
      const [ticks] = rest.match(/^`+/);
      const end = ending(text, ticks, i + ticks.length);
      if (end < 0) refuse("a ` with no end");
      let code = text.slice(i + ticks.length, end);
      if (/^ .*\S.* $/.test(code)) code = code.slice(1, -1);
      out += `<code>${escape(code)}</code>`;
      i = end + ticks.length;
    } else if (c === "<") {
      const [keys] = rest.match(/^<kbd>[^<]+<\/kbd>(?:\+<kbd>[^<]+<\/kbd>)*/) ?? [];
      if (keys) {
        const shown = keys.replace(/<kbd>([^<]+)<\/kbd>/g, (_, name) => `<kbd>${escape(name)}</kbd>`);
        out += keys.includes("</kbd>+") ? `<span class="keys">${shown}</span>` : shown; // pressed at once, so kept on one line
        i += keys.length;
      } else if (/^<[a-z/!?]/i.test(rest)) refuse(`HTML other than <kbd>: ${rest.slice(0, 24)}`);
      else {
        out += "&lt;";
        i++;
      }
    } else if (c === "!" && text[i + 1] === "[") refuse("a picture");
    else if (c === "[") {
      const link = rest.match(/^\[((?:\\.|`[^`]*`|[^\]\\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/);
      if (link) {
        const [whole, label, to] = link;
        if (!label.trim()) refuse("a link with no text");
        if (!PLACE.test(to) || /(^|\/)\.\.?(\/|#|$)/.test(to.replace(/^https:.*/, ""))) refuse(`${to} is neither a path on this site, a heading, nor https`);
        page.links.push({ to, line });
        out += `<a href="${escape(to)}">${inline(label, page, line)}</a>`;
        i += whole.length;
      } else if (/^\[[^\]]*\]\(/.test(rest)) refuse(`a link that can't be read: ${rest.slice(0, 40)}`);
      else {
        out += c;
        i++;
      }
    } else if (/^&(#\d+|#x[\da-f]+|\w+);/i.test(rest)) refuse(`write the character itself, not ${rest.match(/^&[^;]*;/)[0]}`);
    else if (rest.startsWith("__")) {
      const [run] = rest.match(/^_+/); // part of a name, such as __init__.py
      out += run;
      i += run.length;
    } else if ((c === "*" || c === "_") && !(c === "_" && /[\p{L}\p{N}]$/u.test(text.slice(0, i)))) {
      const mark = rest.startsWith("**") ? "**" : c;
      const from = i + mark.length;
      const end = /\s/.test(text[from] ?? " ") ? -1 : closing(mark, from);
      if (end < 0 && mark === "**") refuse("** with no end");
      if (end < 0) {
        out += c;
        i++;
      } else {
        const tag = mark === "**" ? "strong" : "em";
        out += `<${tag}>${inline(text.slice(from, end), page, line)}</${tag}>`;
        i = end + mark.length;
      }
    } else {
      out += escape(c);
      i++;
    }
  }
  return out;
}

// ---- Blocks -------------------------------------------------------------------------------------

const FENCE = /^(`{3,}|~{3,})\s*(\S*)\s*$/;
const ITEM = /^([-*+]|\d{1,3}[.)])( +)(?=\S)/;
const indent = (text) => text.match(/^ */)[0].length;
const starts = (text) => FENCE.test(text) || ITEM.test(text) || /^(#{1,6} |>|\|)/.test(text);

/**
 * How a cell's code may break on a narrow screen: a short name that starts a row stays whole, and a long
 * one breaks between its parts first.
 */
const fit = (html, first) =>
  html.replace(/<code>(.*?)<\/code>/g, (whole, code) => {
    if (words(code).length > 20) return `<code>${code.replace(/[_/=](?=[\w.])|(?<=\w)\.(?=\w)/g, "$&<wbr>")}</code>`;
    return first ? `<code class="one">${code}</code>` : whole;
  });

/** A row's cells. A pipe in a cell is written `\|`. */
const cells = (text) =>
  text.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));

/** `lines` are `{ text, line }`. `tight` leaves out the <p> of a short list item. */
function blocks(lines, page, tight = false, inside = false) {
  const refuse = (why, { line }) => {
    throw new Refused(`${page.file}:${line}: ${why}`);
  };
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const { text, line } = lines[i];
    if (!text.trim()) {
      i++;
      continue;
    }
    if (indent(text)) refuse("an indented line that belongs to nothing above it", lines[i]);

    const fence = text.match(FENCE);
    if (fence) {
      const [, mark, language] = fence;
      if (!LANGUAGES.includes(language)) refuse(`code needs a language, one of ${LANGUAGES.join(", ")}`, lines[i]);
      const first = i;
      const code = [];
      for (i++; i < lines.length && lines[i].text.trim() !== mark; i++) code.push(lines[i].text);
      if (i === lines.length) refuse("code with no end", lines[first]);
      i++;
      out.push(`<div class="code"><pre><code class="${language}">${paint(code.join("\n"), language)}</code></pre></div>`);
      continue;
    }

    const heading = text.match(/^(#{1,6}) +(.*?)\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (inside) refuse("a heading inside a list or a callout", lines[i]);
      if (level < 2 || level > 3) refuse(level === 1 ? "the title is the page's only #" : "only ## and ### headings", lines[i]);
      if (level === 3 && !page.headings.length) refuse("a ### with no ## above it", lines[i]);
      const html = inline(heading[2], page, line);
      const id = anchor(words(html));
      if (!id) refuse("a heading with no words", lines[i]);
      if (page.headings.some((other) => other.id === id)) refuse(`#${id} is taken by another heading on this page`, lines[i]);
      page.headings.push({ level, id, text: words(html), html });
      out.push(`<h${level} id="${id}"><a class="self" href="#${id}">${html}</a></h${level}>`);
      page.marks.push(out.length);
      i++;
      continue;
    }

    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(text)) refuse("a rule across the page", lines[i]);

    if (text.startsWith(">")) {
      const kind = text.match(/^> ?\[!(\w+)\]\s*$/)?.[1];
      if (!CALLOUTS[kind]) refuse("a quote that isn't a [!NOTE], [!TIP], or [!WARNING]", lines[i]);
      const body = [];
      for (i++; i < lines.length && lines[i].text.startsWith(">"); i++) body.push({ ...lines[i], text: lines[i].text.replace(/^> ?/, "") });
      if (!body.some((row) => row.text.trim())) refuse("an empty callout", { line });
      const name = CALLOUTS[kind];
      out.push(`<div class="callout ${name.toLowerCase()}" role="note"><p class="kind">${name}</p>${blocks(body, page, false, true)}</div>`);
      continue;
    }

    if (text.startsWith("|")) {
      const rows = [];
      const first = lines[i];
      for (; i < lines.length && lines[i].text.startsWith("|"); i++) rows.push({ line: lines[i].line, cells: cells(lines[i].text) });
      const [head, rule, ...rest] = rows;
      if (!rule?.cells.every((cell) => /^:?-+:?$/.test(cell))) refuse("a table needs a row of dashes under its first row", first);
      if (!rest.length) refuse("a table with no rows", first);
      const wide = head.cells.length;
      for (const row of rows) if (row.cells.length !== wide) refuse(`${row.cells.length} cells where the table has ${wide} columns`, row);
      const names = head.cells.map((cell) => inline(cell, page, head.line));
      // The roles say again what each part is, because a narrow screen lays a wide table out as blocks,
      // and a browser may then stop calling it a table.
      const body = rest.map(({ cells: row, line: at }) =>
        `<tr role="row">${row.map((cell, k) => `<td role="cell"${wide > 2 && k ? ` data-label="${escape(words(names[k]))}"` : ""}>${fit(inline(cell, page, at), !k)}</td>`).join("")}</tr>`);
      out.push(
        `<table role="table"${wide > 2 ? ' class="wide"' : ""}><thead role="rowgroup"><tr role="row">${names.map((name) => `<th role="columnheader" scope="col">${name}</th>`).join("")}</tr></thead>` +
          `<tbody role="rowgroup">${body.join("")}</tbody></table>`,
      );
      continue;
    }

    const marker = text.match(ITEM);
    if (marker) {
      const ordered = /\d/.test(marker[1]);
      const same = (other) => other && /\d/.test(other[1]) === ordered;
      const items = [];
      let loose = false;
      while (i < lines.length && same(lines[i].text.match(ITEM))) {
        const [whole] = lines[i].text.match(ITEM);
        const deep = whole.length;
        const item = [{ line: lines[i].line, text: lines[i].text.slice(deep) }];
        let blank = false;
        for (i++; i < lines.length; i++) {
          const next = lines[i].text;
          if (!next.trim()) blank = true;
          else if (indent(next) >= deep) blank = false;
          else if (indent(next) && ITEM.test(next.trim())) refuse(`put ${deep} spaces before a list inside this one`, lines[i]);
          else if (blank || starts(next.trim())) break;
          item.push({ line: lines[i].line, text: indent(next) >= deep ? next.slice(deep) : next.trim() });
        }
        while (item.length && !item.at(-1).text.trim()) item.pop();
        if (blank && i < lines.length && same(lines[i].text.match(ITEM))) loose = true;
        // A blank line before anything but a list inside the item sets it apart.
        let fenced = false;
        item.forEach(({ text: own }, k) => {
          if (FENCE.test(own)) fenced = !fenced;
          if (!fenced && !own.trim() && item[k + 1] && !indent(item[k + 1].text) && !FENCE.test(own)) loose = true;
        });
        items.push(item);
      }
      const from = ordered ? Number.parseInt(marker[1], 10) : 1;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}${from === 1 ? "" : ` start="${from}"`}>${items.map((item) => `<li>${blocks(item, page, !loose, true)}</li>`).join("")}</${tag}>`);
      continue;
    }

    const taken = [];
    for (; i < lines.length && lines[i].text.trim() && (!taken.length || !starts(lines[i].text)); i++) taken.push(lines[i].text.trim());
    const html = inline(taken.join("\n"), page, line);
    out.push(tight ? html : `<p>${html}</p>`);
  }
  if (!inside) page.blocks = out;
  return out.join("\n");
}

/** The three lines at a page's top. */
function front(text, file) {
  const [, head, body] = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];
  if (head === undefined) throw new Refused(`${file}:1: no front matter`);
  const own = {};
  head.split("\n").forEach((row, i) => {
    const [, key, value] = row.match(/^(\w+):\s*(.*?)\s*$/) ?? [];
    if (!["title", "description", "sources"].includes(key)) throw new Refused(`${file}:${i + 2}: front matter takes title, description, and sources`);
    own[key] = value.replace(/^(["'])(.*)\1$/, "$2");
  });
  for (const key of ["title", "description", "sources"]) if (!own[key]) throw new Refused(`${file}:1: no ${key}`);
  const [, list] = own.sources.match(/^\[(.*)\]$/) ?? [];
  own.sources = (list ?? "").split(",").map((path) => path.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
  if (!own.sources.length) throw new Refused(`${file}:1: sources is a list of files in [ ]`);
  return { ...own, body, skipped: head.split("\n").length + 2 };
}

/** One page: its front matter, its HTML, its headings and links, and its text in parts for the search. */
export function parse(text, file) {
  const { body, skipped, ...own } = front(text.replaceAll("\r\n", "\n"), file);
  const page = { file, ...own, headings: [], links: [], marks: [], blocks: [] };
  const lines = body.split("\n").map((row, i) => ({ text: row.replaceAll("\t", "    "), line: skipped + i + 1 }));
  page.html = blocks(lines, page);
  if (!page.html) throw new Refused(`${file}: no text`);
  const spoken = (from, to) => words(page.blocks.slice(from, to).join("\n").replace(/<\/(?:p|li|td|th|tr|pre|h\d)>/g, "$& "));
  const at = page.marks;
  page.parts = [
    { text: spoken(0, at.length ? at[0] - 1 : undefined) },
    ...page.headings.map(({ id, text: heading }, i) => ({ id, heading, text: spoken(at[i], at[i + 1] === undefined ? undefined : at[i + 1] - 1) })),
  ];
  return page;
}
