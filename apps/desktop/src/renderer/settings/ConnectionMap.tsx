import { t } from "i18next";
import { ChevronDown, ChevronLeft, ChevronRight, Network } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import type { AccountAccess } from "../../preload/bridge";
import { statusLabel, useShownConnections } from "../ConnectionStatus";
import { IconButton } from "../ui";
import { card } from "./connectionParts";
import { StatusDot } from "./parts";

type Computer = {
  id: string;
  name: string;
  icon: ReactNode;
  /** An account listing alone isn't a connection. A card can also be off or waiting for approval. */
  idle?: string;
  route?: string;
  /** It can't reach this computer back, so its connection only works from here. */
  oneWay?: boolean;
  /** Parallax Connect lists it as offline, which it says while it isn't connected, as its card does. */
  offline?: boolean;
};

export function waitingForAccess(access: AccountAccess): string {
  switch (access.step) {
    case "offline":
      return t("Offline or asleep");
    case "needsCode":
      return access.offline ? t("Offline or asleep") : t("Needs its setup code");
    case "signingIn":
    case "pairing":
      return t("Connecting…");
    case "finishSignIn":
      // The card's short status. Why is on the card.
      return t("Not connected");
    default:
      return t("Needs approval");
  }
}

const PAGE_SIZE = 4;

/** The same sorted computers as the cards below. Only a live app connection gets a solid line. */
export function ConnectionMap({
  here,
  computers,
  onSelect,
}: {
  here: Pick<Computer, "name" | "icon">;
  computers: Computer[];
  onSelect: (index: number) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(true);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(computers.length / PAGE_SIZE);
  const current = Math.min(page, pages - 1);
  const offset = current * PAGE_SIZE;
  const visible = computers.slice(offset, offset + PAGE_SIZE);
  const ids = open ? visible.filter((c) => !c.idle).map((c) => c.id) : [];
  const states = useShownConnections(ids);
  const nodes = visible.map((computer) => {
    const state = states[ids.indexOf(computer.id)];
    const connected = state?.status === "connected";
    const oneWay = connected && !!computer.oneWay;
    const label =
      computer.idle ??
      (oneWay
        ? t("Connected one way")
        : !connected && computer.offline
          ? t("Offline or asleep")
          : state
            ? statusLabel(state)
            : t("Connecting…"));
    return { ...computer, connected, oneWay, label };
  });
  return (
    <section className={`${card} @container mb-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="flex min-h-7 items-center gap-2 rounded-md px-1 text-body font-medium hover:bg-hover"
        >
          <Network aria-hidden className="size-4 text-muted-foreground" />
          {t("Connection map")}
          <ChevronDown
            aria-hidden
            className={`size-3.5 text-muted-foreground ${open ? "" : "-rotate-90"}`}
          />
        </button>
        {open && pages > 1 && (
          <div className="flex items-center gap-1">
            <IconButton
              label={t("Previous")}
              disabled={!current}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft aria-hidden />
            </IconButton>
            <span aria-live="polite" className="text-meta text-muted-foreground tabular-nums">
              {current + 1} / {pages}
            </span>
            <IconButton
              label={t("Next")}
              disabled={current + 1 >= pages}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight aria-hidden />
            </IconButton>
          </div>
        )}
      </div>
      <div id={id} hidden={!open}>
        <div
          className="grid grid-cols-[2rem_minmax(0,1fr)_minmax(0,66%)] @xs:grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,62%)] items-center rounded-b-xl border-t border-border/40 bg-background/40 px-2 py-5 @xs:px-4 @sm:grid-cols-[30%_1fr_43%] @xl:grid-cols-[28%_1fr_34%] @xl:px-8"
          style={{
            backgroundImage:
              "radial-gradient(color-mix(in srgb, var(--muted-foreground) 20%, transparent) 0.8px, transparent 1px)",
            backgroundSize: "16px 16px",
          }}
        >
          <div
            className="flex items-center justify-center gap-2.5 rounded-xl border border-border bg-surface px-2 py-3 @sm:justify-start @sm:px-3"
            title={here.name}
          >
            <span aria-hidden className="shrink-0 text-muted-foreground [&_svg]:size-5">
              {here.icon}
            </span>
            <div className="min-w-0 @max-sm:sr-only">
              <p className="truncate text-body font-medium">{here.name}</p>
              {here.name !== t("This computer") && (
                <p className="truncate text-meta text-muted-foreground">{t("This computer")}</p>
              )}
            </div>
          </div>
          <div aria-hidden className="relative self-stretch">
            <svg
              className="absolute inset-0 size-full"
              viewBox={`0 0 100 ${nodes.length * 100}`}
              preserveAspectRatio="none"
            >
              {nodes.map(({ id, connected, oneWay }, i) => {
                const center = nodes.length * 50;
                const y = i * 100 + 50;
                return (
                  <path
                    key={id}
                    d={`M0 ${center} C38 ${center} 30 ${y} 65 ${y} H100`}
                    fill="none"
                    stroke="currentColor"
                    vectorEffect="non-scaling-stroke"
                    strokeWidth="1.5"
                    strokeDasharray={connected ? undefined : "4 4"}
                    className={
                      oneWay
                        ? "text-warning"
                        : connected
                          ? "text-added"
                          : "text-faint-foreground/60"
                    }
                  />
                );
              })}
            </svg>
            <div className="relative hidden @xl:block">
              {nodes.map(({ id, connected, route }) => (
                <div key={id} className="flex h-18 items-center justify-end pr-4">
                  {connected && route && (
                    <span className="max-w-[80%] truncate rounded-full border border-added/40 bg-surface px-2 py-0.5 text-caption">
                      {route}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div>
            {nodes.map(({ id, name, icon, connected, oneWay, label, route }, i) => (
              <div key={id} className="flex h-18 items-center">
                <button
                  type="button"
                  title={name}
                  onClick={() => onSelect(offset + i)}
                  className="group flex w-full items-center gap-2.5 rounded-xl border border-border bg-surface px-2 py-2 text-left hover:border-accent @xs:px-3"
                >
                  <span
                    aria-hidden
                    className="hidden shrink-0 text-muted-foreground @xs:block [&_svg]:size-4"
                  >
                    {icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{name}</span>
                    <span className="flex items-center gap-1.5 text-meta text-muted-foreground">
                      <StatusDot tone={oneWay ? "warn" : connected ? "on" : "off"} />
                      <span className="truncate">
                        {label}
                        {connected && route && <span className="@xl:sr-only"> · {route}</span>}
                      </span>
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="hidden size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground @xs:block"
                  />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
