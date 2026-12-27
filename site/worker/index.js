// The site's Worker. Only its default export is here, because the runtime takes any other for a handler.
import { answerCounts } from "./counts.js";
import { answer } from "./download.js";

/** What every request to this copy of the script can see. counts.js says what may go in it. */
const shared = {};

export default {
  fetch(request, env, context) {
    const world = {
      page: (asked) => env.ASSETS.fetch(asked),
      get: (url, options) => fetch(url, options),
      cache: caches.default,
      wait: (work) => context.waitUntil(work),
      now: () => Date.now(),
      shared,
    };
    return new URL(request.url).pathname === "/counts" ? answerCounts(request, world) : answer(request, world);
  },
};
