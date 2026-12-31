// What the composer's `@` menu lists and in what order. Pure, so the phone shares it.

import { lastPrompt } from "./attention";
import type { ThreadsState } from "./threads";

/** The most computers, threads on other computers (0101), and models (0110) a message names. */
export const maxMentions = 8;

/** The most files the `@` menu shows. */
const maxFiles = 50;

/** The most threads the `@` menu shows. */
export const maxThreadRows = 6;

/**
 * What a `/`, `@`, or `#` at the start of a word is typing at the end of `before`, the text up to
 * the cursor. A space ends it, but in an `@` that `spaced` says goes on, as a model's name does.
 * `\ufffc` stands for a chip, which no `@` reaches past.
 */
export function typedTrigger(
  before: string,
  spaced: (query: string) => boolean,
): { kind: "/" | "@" | "#"; query: string } | undefined {
  const long = /(?:^|\s)(@)([^\s@\ufffc][^@\ufffc]*\s[^@\ufffc]*)$/.exec(before);
  const match =
    /(?:^|\s)([/@#])(\S*)$/.exec(before) ?? (long && spaced(long[2]!) ? long : undefined);
  return match ? { kind: match[1] as "/" | "@" | "#", query: match[2]! } : undefined;
}

/**
 * `paths` matching `query`: those whose file name starts with it, then those that contain it,
 * then those that have its letters in order, at most `maxFiles`.
 */
export function matchPaths(paths: readonly string[], query: string): string[] {
  const q = query.toLowerCase();
  const rank = (path: string) => {
    const p = path.toLowerCase();
    if (p.slice(p.lastIndexOf("/") + 1).startsWith(q)) return 0;
    if (p.includes(q)) return 1;
    let i = 0;
    for (const c of p) if (c === q[i]) i++;
    return i === q.length ? 2 : 3;
  };
  return paths
    .map((path) => ({ path, rank: rank(path) }))
    .filter((p) => p.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, maxFiles)
    .map((p) => p.path);
}

/**
 * The host's threads for the `@` menu, best first. With nothing typed, its newest, as the sidebar
 * orders them. Otherwise those whose title starts with `query`, then has a word starting with it,
 * then contains it, then whose title and orchestrator hold every word of it, newest first within
 * each, then the ones `found` (`thread/search`, which reads their messages) that none of those
 * caught. Archived threads only show for a query, after the rest.
 */
export function rankThreads(
  state: ThreadsState,
  query: string,
  found: readonly string[],
): string[] {
  const q = query.trim().toLowerCase();
  const newest = (a: (typeof state.threads)[number], b: (typeof state.threads)[number]) =>
    Number(!!a.archived) - Number(!!b.archived) ||
    Date.parse(lastPrompt(b)) - Date.parse(lastPrompt(a));
  if (!q)
    return state.threads
      .filter((t) => !t.archived)
      .sort(newest)
      .map((t) => t.id);
  const words = q.split(/\s+/);
  const repoNames = new Map(state.repos.map((r) => [r.id, r.name.toLowerCase()]));
  const rank = (t: (typeof state.threads)[number]) => {
    const title = (state.titles[t.id] ?? t.title ?? "").toLowerCase();
    if (title.startsWith(q)) return 0;
    if (title.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q))) return 1;
    if (title.includes(q)) return 2;
    const both = `${title} ${repoNames.get(t.repo) ?? ""}`;
    return words.every((w) => both.includes(w)) ? 3 : 4;
  };
  const matched = state.threads
    .map((t) => ({ t, rank: rank(t) }))
    .filter((m) => m.rank < 4)
    .sort((a, b) => a.rank - b.rank || newest(a.t, b.t))
    .map((m) => m.t.id);
  return [...new Set([...matched, ...found])];
}

/** `/name`, `@path`, and pull request URL tokens in sent text: a slash command or skill (no further
 * `/`), a path ending in an extension, so `/usr/bin`, `@someone`, and `@types/node` stay text, or
 * a pull request's GitHub URL. Any may end a sentence or clause. */
export const sentTokens =
  /(?<=^|\s)(\/[\w:-]+|@[\w./-]*\.\w+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)(?=$|\s|[,;:!?)]|\.(?:\s|$))/g;
