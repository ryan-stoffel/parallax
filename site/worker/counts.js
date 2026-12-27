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
const LAST = 604_800; // how long the last counts stand in when GitHub gives none
const API_TIME = 2500; // milliseconds the API has to answer
const TIME = 6000; // and the API and the page together
const SOON = 800; // how long a visitor waits when there are last counts to show meanwhile
const LOOK = 25; // and how often they look

const good = (count) => Number.isSafeInteger(count) && count >= 0;
/** The counts as they are sent, or nothing if they aren't two whole numbers. */
const written = (stars, forks) => (good(stars) && good(forks) ? JSON.stringify({ stars, forks }) : undefined);

async function fromApi(get, all) {
  const reply = await get(API, { headers: { ...NAME, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.any([all, AbortSignal.timeout(API_TIME)]) });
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

const later = (ms) => new Promise((done) => setTimeout(done, ms));

/** What a data center keeps, in Cloudflare's cache: `fresh` and `last` counts, and the notes `refused` and `tried`. */
const store = (cache) => {
  const at = (name) => `https://parallax.codes/counts?${name}`;
  return {
    read: async (name) => (await cache.match(at(name)))?.text(),
    keep: (name, text, seconds) => cache.put(at(name), new Response(text, { headers: { "Cache-Control": `max-age=${seconds}` } })),
  };
};

/** Asks GitHub and keeps what it says. Only an answer touches the counts, so a failure, however late, replaces none. */
async function ask({ get, cache, now, shared }) {
  const { read, keep } = store(cache);
  if ((await read("tried")) !== undefined) return;
  // While this asks, the data center's other copies of the script give the last counts too.
  if (await read("last")) await keep("tried", "", TIME / 1000);
  const all = AbortSignal.timeout(TIME);
  let found;
  if ((await read("refused")) === undefined) {
    found = await quiet(fromApi(get, all));
    if (!found) await keep("refused", "", REFUSED);
  }
  found ??= await quiet(fromPage(get, all));
  if (!found) return keep("tried", "", AGAIN);
  Object.assign(shared, { text: found, until: now() + FRESH * 1000 });
  await Promise.all([keep("last", found, LAST), keep("fresh", found, FRESH)]);
}

/** The counts as JSON, or an empty string when none are known.
 *
 *  Requests that come at once share one question to GitHub, through `shared`, which lives as long as this
 *  copy of the script. Only plain values go in it. In a Worker a promise belongs to the request that made
 *  it, and is never settled if that request is cut off, so nobody waits for another's: each looks at the
 *  values on a timer of its own, and a question that never ends stops counting after a while. */
async function counts(world) {
  const { cache, now, shared, wait } = world;
  const { read } = store(cache);
  const known = () => (shared.until > now() ? shared.text : undefined);
  const fresh = known() ?? (await read("fresh"));
  if (fresh) return fresh;
  const last = await read("last");
  // From here to the claim nothing is awaited, so only one request makes it.
  if (!known() && !(shared.asking > now())) {
    const mine = (shared.asking = now() + TIME + 1000);
    const over = () => shared.asking === mine && (shared.asking = 0);
    wait(ask(world).then(over, over));
  }
  for (let left = last ? SOON : TIME; !known() && shared.asking > now() && left > 0; left -= LOOK) await later(LOOK);
  return known() ?? (await read("last")) ?? shared.text ?? "";
}

/** Answers /counts: `{"stars":4,"forks":1}`, or 204 with nothing when no counts are known. */
export async function answerCounts({ method }, world) {
  if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const text = await counts(world);
  return new Response(method === "HEAD" ? null : text || null, {
    status: text ? 200 : 204,
    headers: {
      ...(text && { "Content-Type": "application/json" }),
      "Cache-Control": text ? `max-age=${FRESH}` : `max-age=${AGAIN}`,
      "Content-Security-Policy": "default-src 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=63072000",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
