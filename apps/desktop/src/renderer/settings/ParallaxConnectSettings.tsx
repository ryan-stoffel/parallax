import { t } from "i18next";
import { Check, ChevronRight, KeyRound, LockKeyhole, Monitor, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { DeviceHost } from "../../preload/bridge";
import { asksForCode, skipCodePrompt, useHoldCodePrompts } from "../AccountPrompts";
import { CodeStep, ComputerRow, SetupCodeDialog } from "../ConnectWizard";
import { localId } from "../hosts";
import { useProfile } from "../profile";
import { Dialog, IconButton } from "../ui";
import { AccessRow, card } from "./connectionParts";
import { AgentActivity, useLocalAccess, type LocalAccess } from "./LanSettings";
import { outlineButton, PageTitle, primaryButton, quietButton, StatusDot, Switch } from "./parts";

function useComputerName() {
  const [name, setName] = useState(() => t("This computer"));
  useEffect(() => window.parallax.onLocalName(setName), []);
  return name;
}

/** Show setup only on a signed-out to signed-in transition, never on an ordinary launch. */
export function ConnectAfterSignIn({ onboarding }: { onboarding: boolean }) {
  const profile = useProfile();
  const signedOut = useRef(false);
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    if (profile === null) {
      signedOut.current = true;
      setOffer(false);
    } else if (profile && signedOut.current) {
      signedOut.current = false;
      setOffer(true);
    }
  }, [profile]);
  return offer && profile && !onboarding ? <SetupOffer onClose={() => setOffer(false)} /> : null;
}

function SetupOffer({ onClose }: { onClose: () => void }) {
  const access = useLocalAccess();
  const name = useComputerName();
  // Keep the same dialog mounted when saving turns the listener on.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open || access.on === undefined || access.relay === undefined) return;
    if (access.on && access.relay) onClose();
    else setOpen(true);
  }, [access.on, access.relay, open, onClose]);
  return open ? <PublishDialog name={name} access={access} onClose={onClose} /> : null;
}

function SettingsRetry({ access }: { access: LocalAccess }) {
  if (!access.connectedNow || !access.settingsError) return null;
  return (
    <div role="alert" className="flex items-center gap-3 py-2 text-meta text-danger">
      {t("Settings")} · {access.settingsError}
      <button type="button" className={outlineButton} onClick={access.reload}>
        {t("Retry")}
      </button>
    </div>
  );
}

function PublicationStatus({ access }: { access: LocalAccess }) {
  if (!access.connectedNow)
    return (
      <>
        <StatusDot tone="off" />
        {t("Not connected")}
      </>
    );
  const online = access.status?.listening && access.status.relay?.connected;
  const problem = access.status?.relay?.problem ?? access.status?.problem;
  return (
    <>
      <StatusDot tone={online ? "on" : problem ? "error" : "off"} />
      {online ? t("Connected") : (problem ?? t("Connecting…"))}
    </>
  );
}

export function ParallaxConnectSettings({ onComputers }: { onComputers: () => void }) {
  const access = useLocalAccess();
  const name = useComputerName();
  const [setup, setSetup] = useState(false);
  const [code, setCode] = useState(false);
  const [stopping, setStopping] = useState(false);
  const published = !!access.relay && !!access.on;
  const relayOnly = access.relay && access.on === false;
  const stopRelay = () => {
    setStopping(true);
    void access.toggleRelay(false).finally(() => setStopping(false));
  };
  return (
    <>
      <PageTitle title="Parallax Connect">
        {t(
          "Reach this computer from your phone and your other computers, wherever they are. Parallax Connect can't read your threads.",
        )}
      </PageTitle>
      {!setup && <SettingsRetry access={access} />}
      <div className={card}>
        <AccessRow
          title={name}
          description={relayOnly ? t("Publish this computer") : t("This computer")}
          status={
            published && (
              <span role="status" className="mt-1 flex items-center gap-2 text-meta">
                <PublicationStatus access={access} />
              </span>
            )
          }
        >
          {published && (
            <button
              type="button"
              className={outlineButton}
              disabled={!access.connectedNow}
              onClick={() => setSetup(true)}
            >
              {t("Set up")}
            </button>
          )}
          <Switch
            label={relayOnly ? t("Publish this computer") : "Parallax Connect"}
            checked={published}
            disabled={
              !access.connectedNow ||
              stopping ||
              access.relay === undefined ||
              access.on === undefined
            }
            onChange={(next) => (next ? setSetup(true) : stopRelay())}
          />
        </AccessRow>
        {relayOnly && (
          <AccessRow
            title="Parallax Connect"
            description={access.publishing ? t("On") : `${t("Notifications")} · ${t("Webhooks")}`}
          >
            <button
              type="button"
              className={outlineButton}
              disabled={stopping || !access.connectedNow}
              onClick={stopRelay}
            >
              {t("Turn off")}
            </button>
          </AccessRow>
        )}
        <AccessRow title={t("Your computers")}>
          <button type="button" className={outlineButton} onClick={onComputers}>
            {t("Computers")} <ChevronRight aria-hidden />
          </button>
        </AccessRow>
        {published && (
          <AccessRow
            title={t("Setup code")}
            description={t("Adding this computer from another one? Show this code there.")}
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
      </div>
      {setup && <PublishDialog name={name} access={access} onClose={() => setSetup(false)} />}
      {code && (
        <SetupCodeDialog name={name} onReady={access.reload} onClose={() => setCode(false)} />
      )}
    </>
  );
}

function PublishDialog({
  name,
  access,
  onClose,
}: {
  name: string;
  access: LocalAccess;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [publish, setPublish] = useState(true);
  const [push, setPush] = useState<boolean>();
  const [optedOut, setOptedOut] = useState(false);
  const [agents, setAgents] = useState(!!access.agentWork);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [discover, setDiscover] = useState(false);
  const published = !!access.on && !!access.relay;
  useHoldCodePrompts();
  useEffect(() => dialog.current?.showModal(), []);
  // Wait for the current preference even when the user hasn't touched the activity switch.
  const waitingForPush =
    publish && !access.publishing && (access.supportsPublishing || push !== undefined);
  // A disconnect during registration invalidates the pending publish.
  const registering = useRef(false);
  useEffect(() => {
    if (!access.connectedNow) registering.current = false;
  }, [access.connectedNow]);
  // Relay alone may already be on for notifications. Only an explicit publication enables LAN access.
  const proceed = async () => {
    if (busy || !access.connectedNow || waitingForPush) return;
    setError(undefined);
    setBusy(true);
    try {
      registering.current = true;
      const changePush =
        publish && access.publishing && push !== undefined && push !== access.publishing.relayPush;
      // Registration can start the relay. Honor an opt-out before it can send another alert.
      if (changePush && !push && !published) {
        const answer = await window.parallax.request(localId, "host/settings/set", {
          relayPush: false,
        });
        if (!dialog.current?.open || !registering.current) return;
        if ("error" in answer) return setError(answer.error.message);
        if (answer.result.relayPush !== false)
          return setError(t("Couldn't save the setting on {{host}}", { host: name }));
        access.publicationSaved(answer.result);
        setOptedOut(true);
        access.reload();
      }
      if (publish && !published) {
        const failed = await window.parallax.registerRelay();
        if (!dialog.current?.open || !registering.current) return;
        if (failed) return setError(failed);
      }
      const changeAgents = publish && access.canAgentWork && agents !== access.agentWork;
      if (publish !== published || changeAgents || changePush) {
        const answer = await window.parallax.request(localId, "host/settings/set", {
          ...(publish !== published && { relay: publish, ...(publish && { remote: true }) }),
          ...(changePush && (push || published) && { relayPush: push }),
          ...(changeAgents && { agentWork: agents }),
        });
        if ("result" in answer && registering.current) access.publicationSaved(answer.result);
        access.reload();
        if ("error" in answer) return setError(answer.error.message);
      }
      setDiscover(true);
    } catch (why) {
      setError(why instanceof Error ? why.message : String(why));
    } finally {
      setBusy(false);
    }
  };
  const close = () => dialog.current?.close();
  return (
    <Dialog
      width="lg"
      ref={dialog}
      aria-labelledby={titleId}
      onClose={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <div className="flex max-h-[85vh] flex-col">
        <header className="flex items-center justify-between gap-3 px-5 pt-5">
          <h2 id={titleId} className="text-heading font-semibold">
            {t("Set up Parallax Connect")}
          </h2>
          <IconButton disabled={busy} label={t("Close")} onClick={close}>
            <X aria-hidden />
          </IconButton>
        </header>
        <ol className="mx-5 my-4 flex gap-1 rounded-xl bg-hover p-1">
          {[t("Publish"), t("Your computers")].map((title, i) => {
            const current = i === Number(discover);
            return (
              <li
                key={i}
                aria-current={current ? "step" : undefined}
                className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-body ${current ? "bg-surface font-medium shadow-sm" : "text-muted-foreground"}`}
              >
                <span
                  className={`grid size-5 shrink-0 place-items-center rounded-full text-meta ${current ? "bg-accent text-white" : "bg-hover"}`}
                >
                  {discover && !i ? <Check aria-hidden className="size-3.5" /> : i + 1}
                </span>
                {title}
              </li>
            );
          })}
        </ol>
        <div className="min-h-0 overflow-y-auto px-5 pb-5">
          {discover ? (
            <AccountComputers name={name} access={access} published={publish} />
          ) : (
            <>
              <div className={card}>
                <AccessRow
                  title={t("Publish this computer")}
                  description={t(
                    "Make {{name}} available to your devices over the internet and your local network.",
                    { name },
                  )}
                >
                  <Switch
                    checked={publish}
                    label={t("Publish this computer")}
                    onChange={setPublish}
                    disabled={busy}
                  />
                </AccessRow>
                {publish && access.publishing && (
                  <AgentActivity
                    checked={push ?? access.publishing.relayPush}
                    disabled={busy || !access.connectedNow}
                    onChange={setPush}
                  />
                )}
                {publish && access.canAgentWork && (
                  <AccessRow
                    title={t("Agents can work here")}
                    description={t(
                      "Let agents on your other computers run commands on this one, as you. Use it to hand work to this computer. Needs Parallax Connect, and turns on pairing.",
                    )}
                  >
                    <Switch
                      checked={agents}
                      label={t("Agents can work here")}
                      onChange={setAgents}
                      disabled={busy}
                    />
                  </AccessRow>
                )}
              </div>
              <p className="mt-4 flex gap-2 text-meta text-muted-foreground">
                <LockKeyhole aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {access.approval === false
                  ? t("Connections are end-to-end encrypted. Only devices on your account get in.")
                  : t("Connections are end-to-end encrypted. New devices need approval.")}
              </p>
              {waitingForPush && <SettingsRetry access={access} />}
              {(error || !access.connectedNow) && (
                <p role="alert" className="mt-3 text-body text-danger">
                  {access.connectedNow ? error : t("Not connected")}
                </p>
              )}
              {optedOut && (
                <p role="status" className="mt-1 text-body text-muted-foreground">
                  {t("Saved")} · {t("Publish agent activity")} · {t("Off")}
                </p>
              )}
            </>
          )}
        </div>
        <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">
          {discover ? (
            <button type="button" className={primaryButton} onClick={close}>
              {t("Done")}
            </button>
          ) : (
            <>
              <button type="button" className={quietButton} onClick={close} disabled={busy}>
                {t("Not now")}
              </button>
              <button
                type="button"
                className={primaryButton}
                disabled={busy || !access.connectedNow || waitingForPush}
                onClick={() => void proceed()}
              >
                {busy ? t("Saving…") : t("Continue")}
              </button>
            </>
          )}
        </footer>
      </div>
    </Dialog>
  );
}

function AccountComputers({
  name,
  access,
  published,
}: {
  name: string;
  access: LocalAccess;
  published: boolean;
}) {
  const [devices, setDevices] = useState<DeviceHost[]>([]);
  const [showCode, setShowCode] = useState(false);
  useEffect(() => window.parallax.onDevices(setDevices), []);
  useEffect(() => {
    void window.parallax.discoverAccount();
    const timer = setInterval(() => void window.parallax.discoverAccount(), 5_000);
    return () => clearInterval(timer);
  }, []);
  const computers = devices.filter((d) => d.id.startsWith("account:"));

  return (
    <>
      <ul aria-label={t("Your computers")} className={card}>
        <li className="flex items-center gap-3 border-b border-border px-3 py-3 last:border-none">
          <Monitor aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-body font-medium">{name}</span>
          <span className="flex items-center gap-2 text-meta text-muted-foreground" role="status">
            {published ? <PublicationStatus access={access} /> : t("This computer")}
          </span>
        </li>
        {computers.map((device) => (
          <DiscoveryComputer key={device.id} device={device} />
        ))}
      </ul>
      {!computers.length && (
        <p className="mt-3 text-body text-muted-foreground">
          {t("Sign in to Parallax on another computer and publish it to see it here.")}
        </p>
      )}
      {published && (
        <button
          type="button"
          className={`${outlineButton} mt-4`}
          disabled={!access.connectedNow}
          onClick={() => setShowCode(true)}
        >
          <KeyRound aria-hidden />
          {t("Show setup code")}
        </button>
      )}
      {showCode && (
        <SetupCodeDialog name={name} onReady={access.reload} onClose={() => setShowCode(false)} />
      )}
    </>
  );
}

/** Keep each device's manual entry open through pairing and a rejected code. */
function DiscoveryComputer({ device }: { device: DeviceHost }) {
  const [typing, setTyping] = useState(false);
  const asking = asksForCode(device);
  const eligible = device.enabled && (device.access?.step === "needsCode" || asking);
  if (typing && !eligible) setTyping(false);
  const showing = eligible && (typing || device.access?.step !== "needsCode");
  useEffect(() => {
    if (showing && asking) skipCodePrompt(device.id);
  }, [device.id, showing, asking]);
  const enter = () => setTyping(true);
  // A late answer to a comparison must not close a newer manual entry.
  const finish = () => {
    if (typing) setTyping(false);
  };
  if (!showing) return <ComputerRow device={device} onEnterCode={enter} />;
  return (
    <li className="border-b border-border py-3 last:border-none">
      <CodeStep
        key={typing ? "type" : "compare"}
        computer={device}
        manual={{ active: typing, enter }}
        onCancel={finish}
        onPaired={finish}
      />
    </li>
  );
}
