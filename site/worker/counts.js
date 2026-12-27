// The repository's star and fork counts, for the GitHub button on every page: /counts. GitHub is asked
// from here so that no visitor's browser has to. Nothing of a visitor's request goes into what is asked
// or kept: not its address, its headers, or its query. It writes no logs.
//
// GitHub is asked in two ways. Its API is the documented one, but without a token it answers 60 requests
// an hour for each address, and Workers share their addresses with everyone else's, so it often refuses.
// The repository's public page has the same two numbers and no such limit, and is much larger. So the API
// goes first, and for a while after it refuses, only the page is asked.
const API = "https://api.github.com/repos/ryan-stoffel/parallax";
const PAGE = "https://github.com/ryan-stoffel/parallax";
const NAME = { "User-Agent": "parallax.codes" }; // the API answers nobody who gives none

const FRESH = 120; // seconds the counts are kept before GitHub is asked again
const AGAIN = 60; // and after GitHub gave none
const REFUSED = 1800; // how long the API is left alone after it refuses
const SOON = 800; // milliseconds a visitor waits for GitHub when there are last counts to show meanwhile
const LAST = 604_800; // how long the last counts stand in when GitHub gives none
const BROWSER = 30; // and how long a browser may reuse them from one page to the next

const good = (count) => Number.isSafeInteger(count) && count >= 0;
/** The counts as they are sent, or nothing if they aren't two whole numbers. */
const written = (stars, forks) => (good(stars) && good(forks) ? JSON.stringify({ stars, forks }) : undefined);

async function fromApi(get, all) {
  const reply = await get(API, { headers: { ...NAME, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.any([all, AbortSignal.timeout(2500)]) });
  if (!reply.ok) return undefined;
  const { stargazers_count: stars, forks_count: forks } = await reply.json();
  return written(stars, forks);
}

async function fromPage(get, all) {
  const reply = await get(PAGE, { headers: { ...NAME, Accept: "text/html" }, signal: all });
  if (!reply.ok) return undefined;
  const [, stars, forks] = /"stargazerCount":(\d+),[^{}]{0,80}?"forksCount":(\d+)[,}]/.exec(await reply.text()) ?? [];
  return stars && written(Number(stars), Number(forks));
}

const quiet = (asked) => asked.catch(() => undefined);

/** The counts as JSON, or an empty string when none are known. */
async function counts(world) {
  const { cache, wait } = world;
  const key = "https://parallax.codes/counts";
  const [last, refused] = [`${key}?last`, `${key}?refused`];
  const kept = await cache.match(key);
  if (kept) return kept.text();
  const before = (await (await cache.match(last))?.text()) ?? "";
  const asked = ask(world, { key, last, refused, before });
  if (!before) return asked;
  wait(asked); // GitHub's answer is kept for the next one who asks, even when it's too late for this one
  let timer;
  const late = new Promise((done) => (timer = setTimeout(done, SOON, before)));
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

/** Asks GitHub, keeps what it says, and gives that, or `before` when it says nothing. */
async function ask({ get, cache, wait }, { key, last, refused, before }) {
  const keep = (at, text, seconds) => wait(cache.put(at, new Response(text, { headers: { "Cache-Control": `max-age=${seconds}` } })));
  const all = AbortSignal.timeout(6000);
  let found;
  if (!(await cache.match(refused))) {
    found = await quiet(fromApi(get, all));
    if (!found) keep(refused, "", REFUSED);
  }
  found ??= await quiet(fromPage(get, all));
  const text = found ?? before;
  keep(key, text, found ? FRESH : AGAIN);
  if (found) keep(last, found, LAST);
  return text;
}

/** Answers /counts: `{"stars":4,"forks":1}`, or 204 with nothing when no counts are known. */
export async function answerCounts({ method }, world) {
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const text = await counts(world);
  return new Response(method === "HEAD" ? null : text || null, {
    status: text ? 200 : 204,
    headers: {
      ...(text && { "Content-Type": "application/json" }),
      "Cache-Control": text ? `max-age=${BROWSER}` : "no-store",
      "Content-Security-Policy": "default-src 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=63072000",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
