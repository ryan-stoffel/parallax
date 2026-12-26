import { t } from "i18next";
import { useEffect, useRef, useState } from "react";

import type { TerminalTarget } from "../preload/bridge";
import { notify } from "./notifications";
import { TerminalView } from "./Terminal";

/**
 * A terminal running a sign-in on a host, in this computer's plxd, as the window's terminal
 * `sign-in`: a CLI's own (0004), a provider instance's `login`, a CLI's install, or an SSH host's
 * login (0007). `onExit` runs when it ends; a terminal that fails says why in a notification.
 * Closing the pane (`onClose`, told whether it had ended, or unmounting) ends it if it's still
 * running.
 */
export function SignInTerminal({
  target,
  name,
  onExit,
  onClose,
}: {
  /** A CLI's, a provider instance's, or an SSH host's sign-in, or a CLI's install. */
  target: Exclude<TerminalTarget, { path: string }>;
  /** What signs in, as people know it, such as "Claude Code". */
  name: string;
  onExit: () => void;
  onClose: (ended: boolean) => void;
}) {
  const [ended, setEnded] = useState(false);
  // It opens under the button that asked for it, which can be at the bottom of a scrolled page.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const install = "install" in target;
  return (
    <div ref={box} className="flex flex-col gap-2 border-border px-4 py-3 not-last:border-b">
      <div className="flex items-center justify-between gap-4">
        <span className="text-body text-muted-foreground">
          {install
            ? ended
              ? t("{{name}} install ended.", { name })
              : t("Installing {{name}}…", { name })
            : ended
              ? t("{{name}} sign-in ended.", { name })
              : t("Signing in to {{name}}…", { name })}
        </span>
        <button
          type="button"
          onClick={() => onClose(ended)}
          className="-my-1 rounded-md px-2.5 py-1 text-body text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          {ended ? t("Close") : t("Cancel")}
        </button>
      </div>
      {/* The fit addon sizes the terminal to the inner box, so the padding goes outside it. */}
      <div className="h-64 rounded-md border border-border bg-surface p-2">
        <TerminalView
          key={JSON.stringify(target)}
          id="sign-in"
          target={target}
          label={
            install
              ? t("{{name}} install terminal", { name })
              : t("{{name}} sign-in terminal", { name })
          }
          onEnd={(why) => {
            setEnded(true);
            if (why)
              return notify({
                tone: "error",
                title: install
                  ? t("Couldn't install {{name}}", { name })
                  : t("Couldn't sign in to {{name}}", { name }),
                body: why,
              });
            onExit();
          }}
        />
      </div>
    </div>
  );
}
