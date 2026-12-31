import { t } from "i18next";
import { ChevronRight, KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { DeviceHost, JoinedDevice } from "../../preload/bridge";
import { useConnectedNow, useRealConnections } from "../ConnectionStatus";
import { hereChanged, hereTroubles, turnOnConnect, useHere } from "../connectHealth";
import { SetupCodeDialog } from "../ConnectWizard";
import { localId } from "../hosts";
import { locale } from "../locale";
import { dismiss, notify, notifySystem, update } from "../notifications";
import { useProfile } from "../profile";
import { ConfirmDialog } from "../ui";
import { AccessRow, card } from "./connectionParts";
import { ConnectTroubles } from "./ConnectTroubles";
import { useAccountSignIn, useLocalAccess } from "./LanSettings";
import { outlineButton, PageTitle, StatusDot, Switch } from "./parts";

/**
 * Signing in is the whole setup (PLX-1995): on a signed-out to signed-in change, never on an
 * ordinary launch, this turns Parallax Connect on for this computer with nothing to answer. It
 * also shows the notice for each device that joins the account.
 */
export function ConnectAfterSignIn() {
  const profile = useProfile();
  const signedOut = useRef(false);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (profile === null) {
      signedOut.current = true;
      setFresh(false);
    } else if (profile && signedOut.current) {
      signedOut.current = false;
      // A browser is no computer to connect.
      setFresh(!window.parallax.web);
    }
  }, [profile]);
  return (
    <>
      {fresh && <TurnOn onDone={() => setFresh(false)} />}
      <JoinedNotices />
    </>
  );
}

/** Turns Parallax Connect on once this computer's settings say it's off, then is done. */
function TurnOn({ onDone }: { onDone: () => void }) {
  const connected = useConnectedNow(localId);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    void (async () => {
      const answer = await window.parallax.request(localId, "host/settings/get", {});
      if (!current) return;
      onDone();
      if ("error" in answer || (answer.result.relay && answer.result.remote)) return;
      const failed = await turnOnConnect();
      if (failed)
        notify({
          key: "connect-fix",
          tone: "error",
          title: t("Couldn't turn on Parallax Connect"),
          body: failed,
        });
    })();
    return () => {
      current = false;
    };
    // `onDone` is new each render; only the connection matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  return null;
}

/**
 * One notice for every device that joined the account by itself and that the user hasn't closed the
 * notice of (PLX-1798): it's the only sign of one that shouldn't be there, so it stays until its X,
 * which tells the app they were seen. Each has its Remove, which asks first: removing also makes
 * every computer ask before the next device joins. A removed device that some computer still lets
 * in (its `still`) stays, without Remove, and says which computers, until each has heard.
 */
function JoinedNotices() {
  const [joined, setJoined] = useState<JoinedDevice[]>([]);
  // The account's computers by host id, which is what a computer that joined goes by. One often
  // joins before the account lists it, so its line gets its name once that's known.
  const [computers, setComputers] = useState(new Map<string, string>());
  const [removing, setRemoving] = useState<JoinedDevice & { computer: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const told = useRef(new Set<string>());
  // The list as the app last gave it, for what a Remove left.
  const latest = useRef<JoinedDevice[]>([]);
  useEffect(
    () =>
      window.parallax.onDeviceJoined((devices) => {
        latest.current = devices;
        setJoined(devices);
      }),
    [],
  );
  useEffect(
    () =>
      window.parallax.onDevices((devices) =>
        setComputers(
          new Map(devices.filter((d) => d.id.startsWith("account:")).map((d) => [d.id, d.name])),
        ),
      ),
    [],
  );
  // The ids in the order their lines are shown, while the notice is open: a line and its Remove
  // stay where they are, and a newer device goes below them.
  const shown = useRef<string[]>([]);
  // What the open notice says, and about which devices.
  const said = useRef("");
  const since = useRef(0);
  useEffect(() => {
    // Hidden while its dialog asks, and back if the answer was Cancel.
    if (!joined.length || removing) {
      shown.current = [];
      return dismiss(JOINED_KEY);
    }
    const open = shown.current.length > 0;
    const kept = shown.current.filter((id) => joined.some((each) => each.id === id));
    const order = [...kept, ...joined.map((each) => each.id).filter((id) => !kept.includes(id))];
    shown.current = order;
    const named = order.map((id) => {
      const each = joined.find((one) => one.id === id)!;
      return { ...each, name: each.name || computers.get(id) || "", computer: computers.has(id) };
    });
    // Removed, and still let in by a computer that hasn't heard of that.
    const left = named.filter((device) => device.still);
    const why = (still: string[]) =>
      t("Not confirmed yet by {{computers}}, so it may still have access there.", {
        computers: new Intl.ListFormat(locale(), { type: "conjunction" }).format(still),
      });
    // One the user closed can come back this way, with no name.
    const has = (name: string) =>
      t("{{name}} may still have access", { name: name || t("A removed device") });
    const rows = named.map((device) => {
      if (device.still) return { text: has(device.name), detail: why(device.still) };
      return {
        text: device.name || t("A new device"),
        // The computer it signed in to, which is where to look for it.
        ...(device.host &&
          device.host !== device.name && { detail: t("Joined {{host}}", { host: device.host }) }),
        action: {
          label: t("Remove"),
          run: () => {
            setError(undefined);
            setRemoving(device);
          },
        },
      };
    });
    // The OS says so too while the window is in the back, once for each that's new. One that's
    // removed may be gone in a moment, so it isn't news.
    const news = joined.some((each) => !each.still && !told.current.has(each.id));
    told.current = new Set(joined.map((each) => each.id));
    const always = {
      key: JOINED_KEY,
      sticky: true,
      onClose: () => {
        void window.parallax.closeJoined(joined.map((each) => each.id));
        setJoined([]);
      },
    };
    const fresh = rows.length - left.length;
    const notice =
      fresh > 0
        ? {
            ...always,
            tone: "info" as const,
            // The count once the list is longer than what shows without scrolling.
            title:
              rows.length > ROWS_SHOWN
                ? t("New on your account ({{total}})", { total: rows.length })
                : t("New on your account"),
            body: t("Each can use your computers. Remove cuts one off from all of them.", {
              count: fresh,
            }),
            rows,
          }
        : left.length === 1
          ? // Nothing to press but its X.
            {
              ...always,
              tone: "attention" as const,
              title: has(left[0]!.name),
              body: why(left[0]!.still!),
            }
          : {
              ...always,
              tone: "attention" as const,
              title: t("Removed devices may still have access"),
              rows,
            };
    // In place while it's open, so it doesn't jump over other notices under the pointer, and only
    // when what it says changed: a changed notice takes no click for a moment. The OS still says so
    // for one that's new.
    const says = JSON.stringify([notice, order]);
    const same = open && says === said.current;
    said.current = says;
    // It takes no click for a moment from when it last changed: a second click on what was there
    // before would remove or close what's there now.
    if (!same) since.current = performance.now();
    const timed = { ...notice, since: since.current };
    if (!open) notify({ ...timed, system: news });
    else if (!same) update(timed);
    if (open && news) notifySystem(notice);
  }, [joined, computers, removing]);
  useEffect(() => {
    const shown = dialog.current;
    if (!removing || !shown) return;
    shown.showModal();
    // Cancel and Escape close it without a word to React.
    const closed = () => setRemoving(undefined);
    shown.addEventListener("close", closed);
    return () => shown.removeEventListener("close", closed);
  }, [removing]);
  if (!removing) return null;
  const remove = async () => {
    setBusy(true);
    const result = await window.parallax.removeJoined(removing.id);
    setBusy(false);
    // Failed, it's still in, and its notice comes back when this closes.
    if (typeof result === "string") return setError(result);
    dialog.current?.close();
    // Computers that couldn't say whether they let it in, as one that's offline can't.
    if (result.unheard.length)
      return notify({
        tone: "attention",
        title: t("Removed {{name}} here", { name: removing.name || t("A new device") }),
        body: t("Not confirmed yet by {{computers}}, so it may still have access there.", {
          computers: new Intl.ListFormat(locale(), { type: "conjunction" }).format(result.unheard),
        }),
      });
    // A computer known to let it in still does, which its notice says instead.
    if (latest.current.some((each) => each.id === removing.id)) return;
    notify({
      tone: "success",
      title: removing.name
        ? t("Removed {{name}}", { name: removing.name })
        : t("Removed the device"),
    });
  };
  return (
    <ConfirmDialog
      ref={dialog}
      title={
        removing.name ? t("Remove {{name}}?", { name: removing.name }) : t("Remove this device?")
      }
      action={t("Remove")}
      {...(busy && { busy: t("Removing…") })}
      {...(error && { error })}
      onConfirm={() => void remove()}
    >
      {removing.computer
        ? t(
            "{{name}} is a computer on your account. Removed, none of your computers or devices reach it anymore, and its agents can't work on your other computers. From then on, each computer asks before a new device joins. Keep it if it's yours.",
            { name: removing.name },
          )
        : t(
            "It loses access to all your computers. From then on, each computer asks before a new device joins. That switch is in Settings, Parallax Connect. Removed by mistake? Choose Start over on it and allow it here.",
          )}
    </ConfirmDialog>
  );
}

const JOINED_KEY = "joined";
/** How many of the notice's lines show before its list scrolls. */
const ROWS_SHOWN = 5;

/**
 * Require approval for new devices (PLX-1798) across this computer and every connected account
 * computer with the setting. Each keeps its own, and an update can turn it on for some, so this
 * says how many have it on and sets them all at once. This computer's is `here`, which `useLocalAccess` keeps reading until plxd has
 * heard of a sign-in or sign-out in the app: plxd leaves it out while its user is signed out.
 */
function useApproval(name: string, here: boolean | undefined, reload: () => void) {
  const [devices, setDevices] = useState<DeviceHost[]>([]);
  useEffect(() => window.parallax.onDevices(setDevices), []);
  const account = devices.filter((d) => d.id.startsWith("account:"));
  const ids = [localId, ...account.map((d) => d.id)];
  const states = useRealConnections(ids);
  const connected = ids.filter((_, i) => states[i]?.status === "connected");
  const key = connected.join("\n");
  // Each other connected computer's setting, for those whose plxd has it, and the ones that
  // answered with an error.
  const [others, setOthers] = useState<Record<string, boolean>>({});
  const [unread, setUnread] = useState<string[]>([]);
  const values = { ...others, ...(here !== undefined && { [localId]: here }) };
  const nameOf = (id: string) =>
    id === localId ? name : (account.find((d) => d.id === id)?.name ?? "");
  const list = (those: string[]) =>
    new Intl.ListFormat(locale(), { type: "conjunction" }).format(those.map(nameOf));
  // Computers on the account whose setting this app can't read now: not connected, or no answer.
  const unknown = account
    .map((d) => d.id)
    .filter((id) => !connected.includes(id) || unread.includes(id));
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState(0);
  useEffect(() => {
    let current = true;
    const hosts = key ? key.split("\n").filter((id) => id !== localId) : [];
    void Promise.all(
      hosts.map(async (id) => {
        const answer = await window.parallax.request(id, "host/settings/get", {});
        // The field is PLX-1798's, absent from an older plxd.
        const value =
          "result" in answer
            ? (answer.result as { requireApproval?: boolean }).requireApproval
            : ("error" as const);
        return [id, value] as const;
      }),
    ).then((answers) => {
      if (!current) return;
      setUnread(answers.filter((each) => each[1] === "error").map((each) => each[0]));
      setOthers(
        Object.fromEntries(
          answers.filter((each): each is [string, boolean] => typeof each[1] === "boolean"),
        ),
      );
    });
    return () => {
      current = false;
    };
  }, [key, read]);
  const total = Object.keys(values).length;
  const on = Object.values(values).filter(Boolean).length;
  return {
    total,
    on,
    // On for some and off for others: the switch shows neither, and a click turns it on for all.
    mixed: on > 0 && on < total,
    busy,
    unknown: unknown.length
      ? t("Not known for {{computers}}.", { computers: list(unknown) })
      : undefined,
    summary:
      on === 0
        ? t("A device signed in to your account can connect without asking, with full access.")
        : on === total
          ? t("Your computers show a code and ask you before a new device can use them.")
          : t("On for {{on}} of {{total}} computers. Those show a code and ask you first.", {
              on,
              total,
            }),
    set: async (next: boolean) => {
      setBusy(true);
      const failed: string[] = [];
      await Promise.all(
        Object.keys(values).map(async (id) => {
          const answer = await window.parallax.request(id, "host/settings/set", {
            requireApproval: next,
          } as object);
          if ("error" in answer) failed.push(id);
        }),
      );
      if (failed.length)
        notify({
          key: "connect-fix",
          tone: "error",
          title: t("Couldn't change it on {{computers}}", { computers: list(failed) }),
        });
      hereChanged();
      reload();
      setRead((n) => n + 1);
      setBusy(false);
    },
  };
}

/**
 * Settings > Parallax Connect: what's wrong on this computer, if anything, with its one fix, then
 * this computer's switch and status, whether a new device needs approval, and the way to the
 * other computers. A setup code is offered only while approval is required.
 */
export function ParallaxConnectSettings({ onComputers }: { onComputers: () => void }) {
  const access = useLocalAccess();
  const account = useAccountSignIn();
  const here = useHere();
  const [code, setCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = !!access.relay && !!access.on;
  const known = access.relay !== undefined && access.on !== undefined;
  // What still uses the link while Connect is off. An older plxd doesn't say, and then it's both.
  const uses = [
    (access.publishing?.relayPush ?? true) && t("Notifications"),
    (access.publishing?.relayWebhooks ?? true) && t("Webhooks"),
  ].filter((name): name is string => !!name);
  const trouble = hereTroubles(here).find((each) => each.cuts === "both" || each.cuts === "in");
  // A trouble above outranks the link: a computer that dropped off the account can still hold one.
  // The link to Parallax Connect is what the others reach it by. The same-network listener only
  // makes that faster, and Sharing & access says when it's down.
  const linked = on && !trouble && !!access.status?.relay?.connected;
  const toggle = async (next: boolean) => {
    setBusy(true);
    if (next) {
      const failed = await turnOnConnect();
      if (failed)
        notify({
          key: "connect-fix",
          tone: "error",
          title: t("Couldn't turn on Parallax Connect"),
          body: failed,
        });
    } else await access.toggleRelay(false);
    access.reload();
    hereChanged();
    setBusy(false);
  };
  const approval = useApproval(here.name, access.approval, access.reload);
  return (
    <>
      <PageTitle title="Parallax Connect">
        {t(
          "Your computers and your phone, connected through your Parallax account, wherever they are. Parallax Connect can't read your threads.",
        )}
      </PageTitle>
      <ConnectTroubles
        here={here}
        signingIn={account.signingIn}
        onSignIn={account.onSignIn}
        onComputers={onComputers}
      />
      <div className={card}>
        <AccessRow
          title={here.name}
          description={t("This computer")}
          status={
            !access.connectedNow ? (
              // plxd is down or restarting, which is why the switch can't be used.
              <span role="status" className="mt-1 flex items-center gap-2 text-meta">
                <StatusDot tone="off" />
                {t("Not connected")}
              </span>
            ) : (
              known && (
                <span role="status" className="mt-1 flex items-center gap-2 text-meta">
                  <StatusDot tone={linked ? "on" : on && trouble ? "warn" : "off"} />
                  {linked
                    ? t("Connected. Your other devices can reach it.")
                    : !on
                      ? t("Off. Your other devices can't reach it from other networks.")
                      : trouble
                        ? t("On, but out of reach")
                        : t("Connecting…")}
                </span>
              )
            )
          }
        >
          <Switch
            label="Parallax Connect"
            checked={on}
            disabled={!access.connectedNow || busy || !known || here.profile === null}
            onChange={(next) => void toggle(next)}
          />
        </AccessRow>
        {/* The link alone, kept for notifications and webhooks: off above, and this turns it off too. */}
        {access.relay && access.on === false && uses.length > 0 && (
          <AccessRow title={uses.join(" · ")} description={t("On")}>
            <button
              type="button"
              className={outlineButton}
              disabled={busy || !access.connectedNow}
              onClick={() => void toggle(false)}
            >
              {t("Turn off")}
            </button>
          </AccessRow>
        )}
        {/* plxd leaves it out once signed out: nothing joins by itself, so there's nothing to require. */}
        {approval.total > 0 && (
          <AccessRow
            title={t("Require approval for new devices")}
            anchor="require-approval"
            description={approval.summary}
            status={
              approval.unknown && (
                <span className="mt-1 block text-meta text-muted-foreground">
                  {approval.unknown}
                </span>
              )
            }
          >
            <Switch
              label={t("Require approval for new devices")}
              checked={approval.on > 0 && !approval.mixed}
              mixed={approval.mixed}
              disabled={approval.busy}
              onChange={(next) => void approval.set(next)}
            />
          </AccessRow>
        )}
        {on && approval.on > 0 && (
          <AccessRow
            title={t("Setup code")}
            description={t(
              "Adding this computer from another one? Type this code on the other computer.",
            )}
          >
            <button
              type="button"
              className={outlineButton}
              disabled={!access.connectedNow}
              onClick={() => setCode(true)}
            >
              <KeyRound aria-hidden />
              {t("Show setup code")}
            </button>
          </AccessRow>
        )}
        <AccessRow
          title={t("Your computers")}
          description={t("Everything signed in to your account, and how each is connected.")}
        >
          <button type="button" className={outlineButton} onClick={onComputers}>
            {t("Computers")} <ChevronRight aria-hidden />
          </button>
        </AccessRow>
      </div>
      {code && (
        <SetupCodeDialog name={here.name} onReady={access.reload} onClose={() => setCode(false)} />
      )}
    </>
  );
}
