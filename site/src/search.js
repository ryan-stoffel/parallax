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

/** The words that only join a question together. They never rule a part out. */
const SMALL = new Set(wordsOf("a am an and are as at be but by can can't cannot could did do does doesn't don't for from has have how how's i i'm if in into is isn't it it's its me my not of on or our please should so some than that the their them then there these they this to was we were what what's when where which who why will with won't would you your"));
const matters = (typed) => {
  const main = typed.filter((word) => !SMALL.has(word));
  return main.length ? main : typed; // with nothing else to go by, all of them count
};
const startsSmall = (typed) => [...SMALL].some((word) => word.startsWith(typed));

/** The other forms of a word typed with an ending: "connecting" is also "connect", "connects", and "connected". */
export function forms(typed) {
  const [, root, ending] = typed.match(/^(.{3,}?)(ing|ed|es|s)$/) ?? [];
  if (!root || (ending === "s" && root.endsWith("s"))) return [];
  const roots = [root, `${root}e`];
  if (/([^aeiouls])\1$/.test(root)) roots.push(root.slice(0, -1)); // "running"
  return [...new Set(roots.flatMap((one) => ["", "s", "es", "ed", "ing"].map((end) => one + end)))].filter((word) => word !== typed);
}

/** How much a word counts for, by where it stands. */
const WORTH = { title: 14, heading: 9, page: 3, section: 2, text: 1 };

const CLOSEST = 6; // with fewer parts than this, the closest others fill up the list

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

  /** The words that a typed one stands for, each with how well it fits. */
  meant(typed) {
    const words = new Map(forms(typed).filter((word) => this.words.has(word)).map((word) => [word, 0.7]));
    for (const word of this.starting(typed)) words.set(word, word === typed ? 1 : 0.35 + (0.4 * typed.length) / word.length);
    return words;
  }

  /** What each part scores for one typed word. One that stands for no word is taken for a slip of a letter. */
  scores(typed) {
    let words = this.meant(typed);
    if (!words.size && typed.length > 3) {
      for (const word of this.sorted) if (close(word, typed) || near(word, typed)) words.set(word, 0.5 * (0.35 + (0.4 * typed.length) / word.length));
    }
    const out = new Map();
    for (const [word, fit] of words) {
      for (const [part, worth] of this.words.get(word)) out.set(part, Math.max(out.get(part) ?? 0, worth * fit));
    }
    return { out, words: [...words.keys()] };
  }

  /** Every part for `query`, best first: `all` have each word that matters, and `some` come close. */
  rank(query) {
    if (this.last?.query === query) return this.last;
    const typed = [...new Set(wordsOf(query))];
    let main = matters(typed);
    let each = main.map((word) => this.scores(word));
    const have = () => [...(each[0]?.out.keys() ?? [])].filter((part) => each.every(({ out }) => out.has(part)));
    let all = have();
    // The last word may be the start of a small one, as in "delete m".
    if (!all.length && main.length > 1 && typed.at(-1) === main.at(-1) && !SMALL.has(main.at(-1)) && /[\p{L}\p{N}]$/u.test(query) && startsSmall(main.at(-1))) {
      main = main.slice(0, -1);
      each = each.slice(0, -1);
      all = have();
    }
    const whole = typed.join(" ");
    const core = main.join(" ");
    const bonus = (part) => {
      const { heading, title, text } = this.parts[part];
      const name = matters(wordsOf(heading || title)).join(" ");
      if (name === core) return 12;
      if (main.length > 1 && name.includes(core)) return 8;
      return typed.length > 1 && (this.parts[part].plain ??= wordsOf(text).join(" ")).includes(whole) ? 5 : 0;
    };
    const order = (scored) => scored.sort((a, b) => b.score - a.score || a.part - b.part);
    const sure = new Set(all);
    const some = new Map();
    if (main.length > 1 && main.some((word) => !SMALL.has(word))) {
      // A word that few parts have says more about what is meant than one that many have.
      const weights = each.map(({ out }) => (out.size ? Math.log(1 + this.parts.length / out.size) : 0));
      const most = weights.reduce((sum, weight) => sum + weight, 0);
      each.forEach(({ out }, i) => {
        for (const [part, score] of out) if (!sure.has(part)) some.set(part, (some.get(part) ?? 0) + (score * weights[i]) / most);
      });
    }
    this.last = {
      query,
      typed,
      words: new Set(each.flatMap((found) => found.words)),
      all: order(all.map((part) => ({ part, every: true, score: each.reduce((sum, { out }) => sum + out.get(part), bonus(part)) }))),
      some: order([...some].map(([part, score]) => ({ part, every: false, score }))),
    };
    return this.last;
  }

  /**
   * The best parts for `query`. Those with every word that matters come first, and `total` counts them.
   * After them come a few of the closest others. At most three are from one page.
   */
  find(query, most = 24) {
    const { typed, words, all, some } = this.rank(query);
    const seen = new Map();
    const fit = ({ part }) => {
      const { page } = this.parts[part];
      return seen.set(page, (seen.get(page) ?? 0) + 1).get(page) <= 3;
    };
    const hits = all.filter(fit).slice(0, most);
    if (hits.length < CLOSEST) hits.push(...some.filter(fit).slice(0, Math.min(CLOSEST, most) - hits.length));
    return {
      hits: hits.map((hit) => ({ ...this.parts[hit.part], ...hit, cut: cut(this.parts[hit.part].text, words, typed) })),
      total: all.length,
    };
  }

  /**
   * The keys worth pressing after `query`: each letter or " " after which some part still has every word
   * that matters, and "Enter" when there is something to open.
   */
  next(query) {
    const typed = wordsOf(query);
    const last = /[\p{L}\p{N}]$/u.test(query) ? typed.pop() : "";
    const main = typed.filter((word) => !SMALL.has(word));
    const shared = (words) => words.map((word) => this.scores(word).out).reduce((parts, out) => (parts ? new Set([...parts].filter((part) => out.has(part))) : new Set(out.keys())), undefined);
    const among = shared(main);
    const leads = (word) => {
      if (SMALL.has(word)) return among ? among.size > 0 : shared([...typed, word]).size > 0;
      for (const one of this.meant(word).keys()) for (const part of this.words.get(one).keys()) if (!among || among.has(part)) return true;
      return Boolean(among?.size) && startsSmall(word);
    };
    const keys = new Set();
    const tried = new Set();
    for (const word of [...this.starting(last), ...[...SMALL].filter((word) => word.startsWith(last))]) {
      const key = word[last.length] ?? " ";
      if (tried.has(key) || (key === " " && !last)) continue;
      tried.add(key);
      if (leads(key === " " ? last : last + key)) keys.add(key);
    }
    const { all, some } = this.rank(query);
    if (all.length || some.length) keys.add("Enter");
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
