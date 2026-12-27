// The site's Worker. Only its default export is here, because the runtime takes any other for a handler.
import { answer } from "./download.js";

export default {
  fetch: (request, env, context) =>
    answer(request, {
      page: (asked) => env.ASSETS.fetch(asked),
      get: (url, options) => fetch(url, options),
      cache: caches.default,
      wait: (work) => context.waitUntil(work),
    }),
};
