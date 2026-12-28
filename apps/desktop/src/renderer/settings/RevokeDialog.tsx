import { t } from "i18next";
import { useEffect, useId, useRef, useState } from "react";

import type { RevokeAlso } from "../../preload/bridge";
import type { RelayHost, RemoteSession } from "../../protocol/generated/protocol";
import { Button, Dialog } from "../ui";
import { rowField } from "./parts";

/** The device a session belongs to, by name: another computer's agents have a session of their own. */
const deviceName = (name: string) => name.replace(/ agents$/, "");

/**
 * Asks before Revoke, open while it's mounted. A lost computer can also use its computer key, which
 * lets its agents work on the user's other computers, and any other session it has here, so with the
 * computer picked it offers to cut all of that off in the same step (0115). Only a name ties a
 * session to a computer, so it says which others end, and leaves out a name another computer has.
 * `readComputers` lists the account's, and `sessions` are this computer's.
 */
export function RevokeDialog({
  session,
  sessions,
  readComputers,
  onRevoke,
  onClose,
}: {
  session: RemoteSession;
  sessions: RemoteSession[];
  readComputers: () => Promise<RelayHost[]>;
  onRevoke: (also?: RevokeAlso) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [computers, setComputers] = useState<RelayHost[]>([]);
  useEffect(() => {
    dialog.current?.showModal();
    let open = true;
    void readComputers().then((hosts) => open && setComputers(hosts));
    return () => {
      open = false;
    };
  }, []);
  const name = session.name || t("Unnamed computer");
  const others = computers.filter((c) => !c.thisComputer);
  // The one with its name, unless two share it: the user picks then.
  const alike = others.filter((c) => c.name && c.name === deviceName(session.name));
  const [picked, setPicked] = useState<string>();
  const hostId = picked ?? (alike.length === 1 ? alike[0]!.hostId : "");
  const computer = others.find((c) => c.hostId === hostId);
  const names = [deviceName(session.name), computer?.name].filter(
    (n) => n && !others.some((c) => c.hostId !== hostId && c.name === n),
  );
  const more = sessions.filter((s) => s.id !== session.id && names.includes(deviceName(s.name)));
  const revoke = (also?: RevokeAlso) => {
    dialog.current?.close();
    onRevoke(also);
    onClose();
  };
  return (
    <Dialog ref={dialog} width="md" aria-labelledby={titleId} onClose={onClose}>
      <form method="dialog" className="flex flex-col gap-3 px-5 pt-4 pb-4">
        <h2 id={titleId} className="text-reading font-semibold">
          {t("Revoke {{name}}?", { name })}
        </h2>
        <p className="text-body text-muted-foreground">
          {t(
            "This ends its access to this computer. If it signed in with your account, its key stops working on all your computers for good, and they ask you before letting in another new device.",
          )}{" "}
          {t(
            "To add it again, choose Start over with a new key in its Settings, then allow it or type a setup code there.",
          )}
        </p>
        {others.length > 0 && (
          <label className="flex flex-col gap-1.5 text-body font-medium">
            {t("Which of your computers is it?")}
            <select className={rowField} value={hostId} onChange={(e) => setPicked(e.target.value)}>
              <option value="">{t("None of them")}</option>
              {others.map((c) => (
                <option key={c.hostId} value={c.hostId}>
                  {c.name || t("Unnamed computer")}
                </option>
              ))}
            </select>
          </label>
        )}
        {computer && (
          <p className="text-body text-muted-foreground">
            {t(
              "If it's lost, choose Cut off everything. That also removes the computer from your account and stops its agents from working on your other computers.",
            )}{" "}
            {more.length > 0 &&
              t("It also ends these sessions here: {{names}}.", {
                names: more.map((s) => s.name).join(", "),
              })}{" "}
            {t("If the list has any other entry for that computer, revoke it too.")}
          </p>
        )}
        <p className="text-meta text-muted-foreground">
          {t(
            "A computer that's offline applies this once it's back and syncs. It doesn't cover SSH keys, Tailscale, or accounts signed in on it, such as GitHub and your AI providers. End those separately. If it's signed in to your Parallax account, it stays signed in.",
          )}
        </p>
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <Button type="submit" value="cancel">
            {t("Cancel")}
          </Button>
          {computer ? (
            <>
              <Button variant="outline" onClick={() => revoke()}>
                {t("Revoke device only")}
              </Button>
              <Button
                variant="danger"
                onClick={() =>
                  revoke({ computer: computer.hostId, sessions: more.map((s) => s.id) })
                }
              >
                {t("Cut off everything")}
              </Button>
            </>
          ) : (
            <Button variant="danger" onClick={() => revoke()}>
              {t("Revoke")}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
