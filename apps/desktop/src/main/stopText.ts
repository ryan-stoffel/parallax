import { t } from "i18next";

import type { ConnectStop } from "../protocol/attempt";

/**
 * Why a computer that isn't reachable might not be. From here, one that's asleep, offline, signed
 * out, or has Parallax Connect off all look the same, so its card and its toast name them all.
 */
export const notReachable = (name: string) =>
  t(
    "{{name}} may be asleep, offline or signed out, or Parallax Connect is off there. It reconnects once that's fixed.",
    { name },
  );

/**
 * Why a try at the computer `name` stopped, and what to do about it where there is something
 * (PLX-1996). Nothing where the error's own text says it as well or better: a wrong sentence is
 * worse than a vague one. `lan` is a computer paired by code, whose own text is about its network,
 * and which can be on no account. `signedOut` is whether the app is.
 */
export function stopText(
  { stage, reason }: ConnectStop,
  name: string,
  { lan = false, signedOut = false } = {},
): string | undefined {
  switch (reason) {
    case "wrongKey":
      return t("Another computer answered in place of {{name}}, so Parallax didn't connect.", {
        name,
      });
    case "busy":
      return t("Too many connections to {{name}} are open. Close one, then try again.", { name });
    case "rateLimited":
      return t("Too many requests this minute. Try again shortly.");
    case "dailyLimit":
      return t(
        "{{name}} reached its daily Parallax Connect limit. It connects again once the limit resets.",
        { name },
      );
    case "paused":
      return t(
        "Parallax Connect is paused. {{name}} reconnects by itself once it's back, and still works on the same network.",
        { name },
      );
  }
  if (lan) return undefined;
  switch (reason) {
    case "noToken":
      return signedOut ? t("You're signed out of Parallax. Sign in, then try again.") : undefined;
    case "refused":
      return t("Parallax Connect didn't accept your sign-in. Sign out, then sign in again.");
    case "notFound":
      return t("{{name}} isn't on your account anymore. Sign in to Parallax there again.", {
        name,
      });
    case "offline":
    case "noAnswer":
      return notReachable(name);
    case "unreachable":
    case "timeout":
      if (stage === "relay") return t("This computer can't reach Parallax Connect.");
      if (stage === "signIn")
        return t("Parallax can't reach Clerk, its sign-in service. Try again once it's back.");
  }
  return undefined;
}
