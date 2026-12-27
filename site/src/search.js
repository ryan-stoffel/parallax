// Finds a place in the docs. It works on the file the build writes, and knows nothing of the page, so a
// test can run it. A part is what stands under one heading, or before a page's first.

const WORD = /[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu;
/** The words of a text as it is indexed: lowercase, with no accents or apostrophes, and split at everything else. */
export const wordsOf = (text) => (text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(WORD) ?? []).map((word) => word.replace(/['’]/g, ""));

/** Whether `a` and `b` are one letter apart: one changed, added, left out, or two swapped. */
export function close(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** Whether some start of `word` is one letter from `typed`, as "approvals" is for "aprov". The first letter must be right. */
const near = (word, typed) => word[0] === typed[0] && [0, 1, -1].some((more) => close(word.slice(0, typed.length + more), typed));

/** How much a word counts for, by where it stands. */
const WORTH = { title: 14, heading: 9, page: 3, section: 2, text: 1 };

export class Search {
  constructor({ pages, parts }) {
    this.parts = parts.map(([page, id, heading, text]) => {
      const [url, title, section] = pages[page];
      return { page, url: id ? `${url}#${id}` : url, title, section, heading, text };
    });
    /** For each word, the parts it is in and how much it counts for there. */
    this.words = new Map();
    this.parts.forEach((part, i) => {
      const add = (text, worth, most = worth) => {
        for (const word of wordsOf(text)) {
          if (!this.words.has(word)) this.words.set(word, new Map());
          const places = this.words.get(word);
          places.set(i, Math.min((places.get(i) ?? 0) + worth, Math.max(most, places.get(i) ?? 0)));
        }
      };
      add(part.text, WORTH.text, 4);
      add(part.section, WORTH.section);
      if (part.heading) {
        add(part.title, WORTH.page);
        add(part.heading, WORTH.heading, 13);
      } else add(part.title, WORTH.title, 18);
    });
    this.sorted = [...this.words.keys()].sort();
  }

  /** The indexed words that start with `start`. */
  starting(start) {
    let [low, high] = [0, this.sorted.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.sorted[middle] < start) low = middle + 1;
      else high = middle;
    }
    const out = [];
    for (let i = low; this.sorted[i]?.startsWith(start); i++) out.push(this.sorted[i]);
    return out;
  }

  /** What each part scores for one typed word. One that no word starts with is taken for a slip of a letter. */
  scores(typed) {
    let words = this.starting(typed);
    let share = 1;
    if (!words.length && typed.length > 3) {
      words = this.sorted.filter((word) => close(word, typed) || near(word, typed));
      share = 0.5;
    }
    const out = new Map();
    for (const word of words) {
      const fit = share * (word === typed ? 1 : 0.35 + (0.4 * typed.length) / word.length);
      for (const [part, worth] of this.words.get(word)) out.set(part, Math.max(out.get(part) ?? 0, worth * fit));
    }
    return { out, words };
  }

  /** The best parts for `query`, which must have every word of it. At most three are from one page. */
  find(query, most = 24) {
    const typed = [...new Set(wordsOf(query))];
    if (!typed.length) return { hits: [], total: 0 };
    const each = typed.map((word) => this.scores(word));
    const whole = typed.join(" ");
    let hits = [];
    for (const [part, first] of each[0].out) {
      let score = first;
      for (const { out } of each.slice(1)) score = out.has(part) ? score + out.get(part) : Number.NaN;
      if (Number.isNaN(score)) continue;
      const { heading, title, text } = this.parts[part];
      const name = wordsOf(heading || title).join(" ");
      if (name === whole) score += 12;
      else if (typed.length > 1 && name.includes(whole)) score += 8;
      else if (typed.length > 1 && (this.parts[part].plain ??= wordsOf(text).join(" ")).includes(whole)) score += 5;
      hits.push({ ...this.parts[part], part, score });
    }
    hits.sort((a, b) => b.score - a.score || a.part - b.part);
    const total = hits.length;
    const seen = new Map();
    hits = hits.filter(({ page }) => seen.set(page, (seen.get(page) ?? 0) + 1).get(page) <= 3);
    const words = new Set(each.flatMap((found) => found.words));
    return { hits: hits.slice(0, most).map((hit) => ({ ...hit, cut: cut(hit.text, words, typed) })), total };
  }

  /**
   * The keys worth pressing after `query`: each letter that goes on to a word found together with the
   * words before it, " " after a whole word, and "Enter" when there is something to open.
   */
  next(query) {
    const typed = wordsOf(query);
    const last = /[\p{L}\p{N}]$/u.test(query) ? typed.pop() : "";
    let among;
    for (const word of typed) {
      const { out } = this.scores(word);
      among = new Set([...out.keys()].filter((part) => !among || among.has(part)));
    }
    const keys = new Set();
    for (const word of this.starting(last)) {
      if (among && ![...this.words.get(word).keys()].some((part) => among.has(part))) continue;
      keys.add(word.length > last.length ? word[last.length] : " ");
    }
    if (last && this.find(query, 1).total) keys.add("Enter");
    if (!last && typed.length && among.size) keys.add("Enter");
    return keys;
  }
}

/** Some of `text` around the first word that was found, in pieces: `[text, whether it was found]`. */
export function cut(text, words, typed, long = 150) {
  const found = [];
  for (const { 0: word, index } of text.matchAll(WORD)) {
    const [plain] = wordsOf(word);
    if (!words.has(plain)) continue;
    const start = typed.find((own) => plain.startsWith(own));
    found.push([index, index + (start && plain.length === word.length ? start.length : word.length)]);
  }
  const first = found[0]?.[0] ?? 0;
  let from = first > long * 0.6 ? text.indexOf(" ", first - long * 0.4) + 1 : 0;
  if (from > first) from = first;
  let to = Math.min(text.length, from + long);
  if (to < text.length) to = Math.max(text.lastIndexOf(" ", to), found[0]?.[1] ?? 0);
  const pieces = [[from ? "… " : "", false]];
  let at = from;
  for (const [start, end] of found) {
    if (end > to) break;
    pieces.push([text.slice(at, start), false], [text.slice(start, end), true]);
    at = end;
  }
  pieces.push([text.slice(at, to) + (to < text.length ? " …" : ""), false]);
  return pieces.filter(([piece]) => piece);
}
