// The site's Worker. Only its default export is here, because the runtime takes any other for a handler.
import { answerCounts } from "./counts.js";
import { answer } from "./download.js";
import { add } from "./tally.js";

/** What every request to this copy of the script can see. counts.js says what may go in it. */
const shared = {};

/**
 * A file of public/, or the page that says there is none. A page in a browser may be of another version than
 * the files here, for a moment after a deploy or in a tab that stays open, and asks for one that is gone or
 * not here yet. public/_headers has browsers keep all in /assets for good. This is why wrangler.toml leaves a
 * missing file to the script: that answer must never be kept.
 */
async function page(asked, assets) {
  const reply = await assets.fetch(asked);
  if (reply.status !== 404) return reply;
  const { body, headers } = await assets.fetch(new Request(new URL("/404", asked.url)));
  const kept = new Headers(headers);
  kept.set("Cache-Control", "no-store");
  kept.delete("ETag");
  return new Response(asked.method === "HEAD" ? null : body, { status: 404, headers: kept });
}

export default {
  fetch(request, env, context) {
    const world = {
      page: (asked) => page(asked, env.ASSETS),
      get: (url, options) => fetch(url, options),
      cache: caches.default,
      wait: (work) => context.waitUntil(work),
      now: () => Date.now(),
      // After the answer, which never waits for it.
      count: (system) => context.waitUntil(add(env.DOWNLOADS, system, Date.now())),
      shared,
    };
    return new URL(request.url).pathname === "/counts" ? answerCounts(request, world) : answer(request, world);
  },
};
