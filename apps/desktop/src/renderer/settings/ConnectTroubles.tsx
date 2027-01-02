import { t } from "i18next";
import { CloudOff, LogIn, MonitorX, Network, Power, UserRoundCheck, WifiOff } from "lucide-react";
import { useState, type ReactNode } from "react";

import { setUpAgain } from "../alarms";
import {
  hereChanged,
  hereTroubles,
  turnOnConnect,
  type HereFacts,
  type Trouble,
} from "../connectHealth";
import { localId } from "../hosts";
import { notify } from "../notifications";
import { finishSignIn } from "../profile";
import { card } from "./connectionParts";
import { ConfirmRemove, outlineButton } from "./parts";

const ICONS: Record<Trouble["id"], ReactNode> = {
  noInternet: <WifiOff aria-hidden />,
  signedOut: <LogIn aria-hidden />,
  signInExpired: <LogIn aria-hidden />,
  outage: <CloudOff aria-hidden />,
  tooMany: <MonitorX aria-hidden />,
  connectOff: <Power aria-hidden />,
  notListed: <CloudOff aria-hidden />,
  notOnline: <CloudOff aria-hidden />,
  localNetwork: <Network aria-hidden />,
  finishSignIn: <UserRoundCheck aria-hidden />,
};

/**
 * What's wrong with this computer's side of Parallax Connect (`hereTroubles`), as a card of rows:
 * an icon, what's wrong, and the one button that fixes it. Nothing while all is well. The same
 * card heads Settings > Computers and Parallax Connect, and sits in onboarding and Add a computer.
 */
export function ConnectTroubles({
  here,
  signingIn,
  onSignIn,
  onComputers,
  className = "mb-4",
}: {
  here: HereFacts;
  signingIn?: boolean;
  onSignIn: () => void;
  /** Opens the list of computers, to remove one from a full account. Without it, no button. */
  onComputers?: () => void;
  className?: string;
}) {
  // plxd's own web client can't sign in to an account, so it offers no row whose button would.
  const troubles = hereTroubles(here).filter(
    (trouble) => !(window.parallax.web && trouble.fix === "signIn"),
  );
  if (!troubles.length) return null;
  return (
    <div className={`${card} ${className}`}>
      {troubles.map((trouble) => (
        <TroubleRow
          key={trouble.id}
          trouble={trouble}
          name={here.name}
          signingIn={signingIn}
          onSignIn={onSignIn}
          onComputers={onComputers}
        />
      ))}
    </div>
  );
}

function TroubleRow({
  trouble,
  name,
  signingIn,
  onSignIn,
  onComputers,
}: {
  trouble: Trouble;
  name: string;
  signingIn?: boolean | undefined;
  onSignIn: () => void;
  onComputers?: (() => void) | undefined;
}) {
  const [busy, setBusy] = useState(false);
  // Fix now ends running agents, so it asks first, in place.
  const [asking, setAsking] = useState(false);
  const during = async (title: string, work: () => Promise<string | undefined | void>) => {
    setBusy(true);
    const failed = await work();
    setBusy(false);
    if (failed) notify({ key: "connect-fix", tone: "error", title, body: failed });
  };
  const run = () => {
    switch (trouble.fix) {
      case "signIn":
        return onSignIn();
      case "turnOn":
        return void during(t("Couldn't turn on Parallax Connect"), turnOnConnect);
      case "retry":
        return void during(t("Still out of reach"), async () => {
          await window.parallax.retry(localId);
          await window.parallax.discoverAccount();
          hereChanged();
          // Whether what this row names is over, so a click always has an answer.
          if (!navigator.onLine) return trouble.title;
          if (trouble.id === "outage")
            return typeof (await window.parallax.relayHosts()) === "string"
              ? trouble.title
              : undefined;
          if (trouble.id !== "notOnline") return;
          const answer = await window.parallax.request(localId, "remote/sessions", {});
          return "result" in answer && answer.result.relay?.connected ? undefined : trouble.title;
        });
      case "startService":
        return setAsking(true);
      case "networkSettings":
        return void window.parallax.openLocalNetworkSettings();
      case "removeComputer":
        return onComputers?.();
      case "setUpAgain":
        return void setUpAgain().then(hereChanged);
      case "finishSignIn":
        // It says itself why it couldn't.
        return void during("", finishSignIn);
      case undefined:
        return;
    }
  };
  const waiting = busy || (trouble.fix === "signIn" && signingIn);
  const offered = trouble.fix && (trouble.fix !== "removeComputer" || onComputers);
  return (
    <div
      role="status"
      data-trouble={trouble.id}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-border/40 px-4 py-3 not-last:border-b"
    >
      <div className="flex min-w-[min(16rem,100%)] flex-1 gap-3">
        <span
          className={`mt-0.5 shrink-0 [&_svg]:size-4 ${trouble.cuts === "slow" || trouble.cuts === "some" ? "text-muted-foreground" : "text-warning"}`}
        >
          {ICONS[trouble.id]}
        </span>
        <div className="min-w-0">
          <p className="text-body font-medium">{trouble.title}</p>
          <p className="text-meta text-muted-foreground">
            {asking
              ? t(
                  "This stops the agents running on {{name}}. The background service keeps running after you quit Parallax.",
                  { name },
                )
              : trouble.body}
          </p>
        </div>
      </div>
      {offered && (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {asking && busy ? (
            // Under way, it can't be taken back: one button that says so, and no Cancel.
            <button type="button" disabled className={outlineButton}>
              {t("Stopping agents and fixing…")}
            </button>
          ) : asking ? (
            <ConfirmRemove
              label={t("Stop them and fix")}
              onCancel={() => setAsking(false)}
              onRemove={() =>
                void during(t("Couldn't fix the local network"), async () => {
                  const failed = await window.parallax.startServiceNow();
                  if (!failed) setAsking(false);
                  return failed;
                })
              }
            />
          ) : (
            <button type="button" disabled={!!waiting} onClick={run} className={outlineButton}>
              {trouble.fix === "signIn" && signingIn
                ? t("Waiting for your browser… Choose Allow both times.")
                : trouble.fix === "finishSignIn" && busy
                  ? t("Waiting for your browser… Choose Allow.")
                  : trouble.action}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
