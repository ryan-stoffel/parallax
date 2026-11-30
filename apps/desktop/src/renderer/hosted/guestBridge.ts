// The guest page's `window.parallax` (0108): it has no main process and no host of its own, but the
// transcript it borrows from the app (AgentChat.tsx) reads a few things from the bridge, such as a
// link's site icon. This stand-in does nothing: a listener or watch never fires and returns its
// unsubscribe, a host request answers with an error, and every other call resolves to nothing.

import type { ParallaxBridge } from "../../preload/bridge";

/** What the bridge says of itself: a page on the web, with no updates, glass, or first run. */
const values: Partial<ParallaxBridge> = {
  platform: "web",
  web: true,
  locale: undefined,
  firstRun: false,
  updatable: false,
  transparent: false,
  canBlur: false,
};

const refused = { error: { code: -32601, message: "A guest page has no host to ask." } };

/** A `window.parallax` whose methods refuse or return nothing. */
export function guestBridge(): ParallaxBridge {
  return new Proxy(values, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key as keyof ParallaxBridge];
      // A listener, subscription, or watch hands back its unsubscribe at once.
      if (/^on[A-Z]/.test(key) || key === "subscribe" || key === "watch") return () => () => {};
      if (key === "request") return async () => refused;
      return async () => undefined;
    },
  }) as ParallaxBridge;
}
