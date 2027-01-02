// How the hosted client's pages hear that Parallax Connect is paused (`connectPause.ts`).

import { saysPaused } from "../../protocol/connectPause";

/** Parallax Connect is paused. */
export class Paused extends Error {}

/** `fetch` of the relay's `path`, which rejects with `Paused` while Parallax Connect is. */
export async function askRelay(relay: string, path: string, init: RequestInit): Promise<Response> {
  let answer: Response;
  try {
    answer = await fetch(`${relay}${path}`, { ...init, credentials: "omit" });
  } catch (error) {
    if (await cantRun(relay)) throw new Paused();
    throw error;
  }
  if (!answer.ok && saysPaused(await answer.clone().text())) throw new Paused();
  return answer;
}

/**
 * Whether Cloudflare answers in the relay's place, as with its error 1103. The page can't read that
 * answer, which lacks the relay's CORS headers, and a network that just came back or a filter's block
 * page fails the same way. So this first reads a page that Cloudflare itself serves at the relay's
 * address and any site may read. Then the relay's own refusal of a request with no token, which fails
 * only when the relay doesn't run. And the first once more, as the network may have gone between them.
 * Another error that Cloudflare answers every request with, such as a broken relay's, looks the same.
 */
async function cantRun(relay: string): Promise<boolean> {
  const reads = (path: string) =>
    fetch(`${relay}${path}`, { credentials: "omit" }).then(
      () => true,
      () => false,
    );
  const cloudflare = () => reads("/cdn-cgi/trace");
  return (await cloudflare()) && !(await reads("/v1/hosts")) && (await cloudflare());
}
