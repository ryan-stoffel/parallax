import { t } from "i18next";

import { ParallaxMark } from "../logos";
import { Button } from "../ui/controls";
import { Spinner } from "../ui/marks";

/**
 * What the hosted client shows before the app: each step of reaching a computer. `further` signs
 * in for a computer beyond those the token already reached. `message` and `title` are marked for
 * `t`.
 */
export type Screen =
  | { kind: "link" }
  | { kind: "signIn"; again: boolean; further?: boolean }
  | { kind: "connecting"; name?: string }
  | { kind: "compare"; name: string; code: string }
  | { kind: "waiting"; name: string }
  | {
      kind: "failed";
      message: string;
      values?: Record<string, string | number>;
      /** What failed, when it wasn't connecting. */
      title?: string;
    };

/** What the user chose on a screen. */
export type Action = "signIn" | "match" | "noMatch" | "retry";

/** 6 digits as both ends show them: "123 456". */
const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

/** One step of reaching a computer from this browser, with its choices sent to `act`. */
export function Boot({ screen, act }: { screen: Screen; act: (action: Action) => void }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-md flex-col items-center text-center">
        <ParallaxMark className="mb-6 size-12" />
        <Step screen={screen} act={act} />
      </div>
    </main>
  );
}

function Step({ screen, act }: { screen: Screen; act: (action: Action) => void }) {
  const heading = "text-display font-semibold tracking-tight";
  const body = "mt-2 text-body text-balance text-muted-foreground";
  switch (screen.kind) {
    case "link":
      return (
        <>
          <h1 className={heading}>{t("Open a link from a device you use")}</h1>
          {/* Each name is as Sharing & access shows it. connectionsPage.test.tsx fails when one differs. */}
          <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-left text-body text-muted-foreground">
            <li>{t("Open Parallax on one of your computers.")}</li>
            <li>
              {t("In Settings › {{page}}, turn on {{setting}}.", {
                page: t("Sharing & access"),
                setting: t("Parallax on the web"),
              })}
            </li>
            <li>
              {t(
                "Choose {{button}} beside {{row}}, then open its link in this browser or scan its QR code with this device.",
                { button: t("Show link"), row: t("Open in a browser from anywhere") },
              )}
            </li>
          </ol>
        </>
      );
    case "signIn":
      return (
        <>
          <h1 className={heading}>{t("Sign in to Parallax")}</h1>
          <p className={body}>
            {screen.further
              ? t(
                  "Each of your computers takes only a sign-in made within the last minute. Sign in again to reach this one.",
                )
              : screen.again
                ? t("Your sign-in ended. Sign in again to reach your computers from this browser.")
                : t(
                    "Sign in with your Parallax account to reach your computers from this browser.",
                  )}
          </p>
          <Button variant="primary" className="mt-6" onClick={() => act("signIn")}>
            {t("Sign in")}
          </Button>
        </>
      );
    case "connecting":
      return (
        <p className="flex items-center gap-2 text-body text-muted-foreground">
          <Spinner />
          {screen.name ? t("Connecting to {{name}}…", { name: screen.name }) : t("Connecting…")}
        </p>
      );
    case "compare":
      return (
        <>
          <h1 className={heading}>{t("Is this code on a device you use?")}</h1>
          <p
            aria-label={t("Code", { context: "pairing code" })}
            className="mt-4 w-full rounded-md border border-border py-3 font-mono text-display tracking-[0.3em] tabular-nums"
          >
            {spaced(screen.code)}
          </p>
          <p className={body}>
            {t(
              "{{name}} asks a device where you already use Parallax to allow this browser, and that device shows a code. Go on only if all six digits match, not just the computer's name. Another code means something else is answering.",
              { name: screen.name },
            )}
          </p>
          <div className="mt-6 flex gap-2">
            <Button variant="outline" onClick={() => act("noMatch")}>
              {t("They don't match")}
            </Button>
            <Button variant="primary" onClick={() => act("match")}>
              {t("All six digits match")}
            </Button>
          </div>
        </>
      );
    case "waiting":
      return (
        <>
          <h1 className={heading}>{t("Allow this browser")}</h1>
          <p className={body}>
            {t(
              "Click Allow on the device that showed the code. {{name}} lets this browser in once you do.",
              {
                name: screen.name,
              },
            )}
          </p>
          <Spinner className="mt-6" label={t("Waiting…")} />
        </>
      );
    case "failed":
      return (
        <>
          <h1 className={heading}>{screen.title ? t(screen.title) : t("Couldn't connect")}</h1>
          <p role="alert" className={body}>
            {t(screen.message, screen.values ?? {})}
          </p>
          <Button variant="outline" className="mt-6" onClick={() => act("retry")}>
            {t("Try again")}
          </Button>
        </>
      );
  }
}
