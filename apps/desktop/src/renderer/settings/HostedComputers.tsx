import { t } from "i18next";
import { useEffect, useState } from "react";

import { iconFor, type HostedComputer } from "../../preload/bridge";
import { DeviceIcon } from "../DeviceIcon";
import { card } from "./connectionParts";
import { outlineButton, PageTitle, StatusDot } from "./parts";

/**
 * Settings > Computers in the hosted client (0108): the user's computers it may open, one at a
 * time, which come from the `approvedHosts` of computers this browser reached. Open loads the page
 * anew on that computer, through Clerk's sign-in first when it has no session here.
 */
export function HostedComputers() {
  const [computers, setComputers] = useState<HostedComputer[] | string>();
  const [opening, setOpening] = useState<string>();
  useEffect(() => void window.parallax.computers?.().then(setComputers), []);
  const list = typeof computers === "object" ? computers : [];
  const statusOf = (c: HostedComputer) =>
    c.current
      ? t("Open in this page")
      : c.online
        ? t("On Parallax Connect")
        : t("Offline or asleep");

  return (
    <>
      <PageTitle title={t("Computers")}>
        {t(
          "Your computers this browser can open, one at a time. They come from the lists of computers you already reach here.",
        )}
      </PageTitle>
      {typeof computers === "string" && (
        <p role="alert" className={`${card} px-4 py-3 text-body text-danger`}>
          {computers}
        </p>
      )}
      {list.length > 0 && (
        <ul aria-label={t("Computers")} className="mb-3 flex flex-col gap-3">
          {list.map((c) => (
            <li
              key={c.hostId}
              data-device={c.hostId}
              className={`${card} flex min-h-14 items-center gap-3 px-4 py-3`}
            >
              <DeviceIcon
                icon={iconFor(c.name)}
                className="size-5 shrink-0 text-muted-foreground"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium">{c.name || t("Unnamed computer")}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-meta text-muted-foreground">
                  <StatusDot tone={c.current || c.online ? "on" : "off"} />
                  {statusOf(c)}
                </p>
              </div>
              {!c.current && (
                <button
                  type="button"
                  className={outlineButton}
                  disabled={!c.online || opening !== undefined}
                  onClick={() => {
                    setOpening(c.hostId);
                    void window.parallax.openComputer?.(c.hostId);
                  }}
                >
                  {c.signIn ? t("Sign in and open") : t("Open")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.some((c) => c.signIn) && (
        <p className="max-w-2xl text-meta text-muted-foreground">
          {t(
            "Each computer takes only a sign-in made within the last minute, so opening one for the first time in this browser signs in again.",
          )}
        </p>
      )}
    </>
  );
}
