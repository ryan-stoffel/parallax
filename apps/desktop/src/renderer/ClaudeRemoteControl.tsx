import { t } from "i18next";

import { detailsCard } from "./DetailsCard";
import { Cloud, GitBranch, Network } from "lucide-react";

import type { RemoteControlSession } from "../protocol/generated/protocol";
import { ClaudeLogo, GitHubLogo } from "./logos";
import { Pill, pillAction } from "./Pill";
import { remoteControlLook } from "./remoteControl";
import { menuItem } from "./ui";

/** The name Parallax gives these threads wherever it marks them. */
const NAME = "Claude Remote Control";

/** A Claude Remote Control thread's mark beside its provider's logo, as the sidebar shows it. */
export function RemoteControlBadge({ className = "size-3.5" }: { className?: string }) {
  return (
    <span title={NAME} role="img" aria-label={NAME} className="flex shrink-0">
      <Cloud aria-hidden className={className} />
    </span>
  );
}

/** The state's dot, in its color, pulsing while Claude works. */
function StateDot({ session }: { session?: RemoteControlSession }) {
  const look = session?.state && remoteControlLook[session.state];
  return (
    <span
      aria-hidden
      className={`size-1.5 shrink-0 rounded-full ${look?.dot ?? "bg-faint-foreground/45"} ${look?.pulse ? "animate-pulse" : ""}`}
    />
  );
}

/** Open in Claude: the session at `claude.ai/code`, in the browser. */
function OpenInClaude({ url, className }: { url: string; className: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title={t("Open in Claude")}
      className={className}
    >
      <ClaudeLogo aria-hidden />
      {t("Open in Claude")}
    </a>
  );
}

/**
 * Over the composer of a Claude Remote Control thread: what the session is doing and what that means
 * for a message, with Open in Claude, where a prompt waiting on the user can be answered.
 */
export function RemoteControlPill({ session }: { session?: RemoteControlSession }) {
  const look = session?.state && remoteControlLook[session.state];
  return (
    <Pill
      name={NAME}
      icon={<Cloud />}
      // In full, as the pill can cut it.
      title={
        look
          ? [`${NAME}: ${t(look.label)}`, look.detail && t(look.detail)].filter(Boolean).join("\n")
          : NAME
      }
      label={
        look ? (
          <>
            {t(look.label)}
            {look.detail && <span className="ml-2 text-faint-foreground">{t(look.detail)}</span>}
          </>
        ) : (
          "Remote Control"
        )
      }
      detail={look && <StateDot session={session} />}
      action={session && <OpenInClaude url={session.url} className={pillAction} />}
    />
  );
}

/**
 * Thread details' section for a Claude Remote Control thread: that it is one, what the session is
 * doing, the repository and branch it works in on its own computer, and Open in Claude. `onMove`
 * moves it to its computer through Parallax Connect (PLX-1143), when that plxd can.
 */
export function RemoteControlSection({
  session,
  onMove,
}: {
  session?: RemoteControlSession;
  onMove?: () => void;
}) {
  const look = session?.state && remoteControlLook[session.state];
  const row = "flex min-w-0 items-center gap-2 px-2 py-1 text-body";
  return (
    <section aria-label={NAME} className={`${detailsCard} p-1`}>
      <div className="flex items-center gap-2 px-2 py-1.5 text-body font-medium">
        <span className="relative flex shrink-0">
          <ClaudeLogo aria-hidden />
          <span className="absolute -right-2 -bottom-2 grid size-4 place-items-center rounded-full border border-border bg-surface text-muted-foreground">
            <Cloud aria-hidden className="!size-2.5" strokeWidth={2.5} />
          </span>
        </span>
        <span className="ml-1 truncate">{NAME}</span>
      </div>
      {look && (
        <div className={row} title={look.detail && t(look.detail)}>
          <span className="grid size-4 shrink-0 place-items-center">
            <StateDot session={session} />
          </span>
          <span className="truncate">{t(look.label)}</span>
        </div>
      )}
      {session?.repository && (
        <div className={row} title={session.repository}>
          <GitHubLogo aria-hidden className="shrink-0 text-muted-foreground" />
          <span className="truncate">{session.repository}</span>
        </div>
      )}
      {session?.branch && (
        <div className={row} title={session.branch}>
          <GitBranch aria-hidden className="shrink-0 text-muted-foreground" />
          <span className="truncate">{session.branch}</span>
        </div>
      )}
      {session && <OpenInClaude url={session.url} className={`${menuItem} [&_svg]:!size-4`} />}
      {onMove && (
        <button type="button" onClick={onMove} className={`${menuItem} [&_svg]:!size-4`}>
          <Network aria-hidden />
          {t("Move to Parallax Connect")}
        </button>
      )}
    </section>
  );
}
