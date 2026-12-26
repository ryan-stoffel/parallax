import { t } from "i18next";
import { ArrowUpRight, Layers, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { Trans } from "react-i18next";

import { HOME_VARS, NPM_INSTALLS, npmInstallLine, type ThemePreference } from "../preload/bridge";
import {
  type AccountUsage,
  type CliKind,
  type DetectedCli,
  type KeyAccount,
  type Provider,
  type ProviderEnvVar,
  type ProviderInfo,
  type ProviderInstance,
} from "../protocol/generated/protocol";
import { AddProviderDialog } from "./AddProviderDialog";
import type { SettingsSection } from "./App";
import { statusLabel, useConnectedNow, useShownConnection } from "./ConnectionStatus";
import { describeError } from "./errors";
import { useHosts, type Host } from "./hosts";
import { loadHubs, useHubs } from "./hubs";
import {
  canLink,
  isListed,
  linkProviders,
  removeEverywhere,
  saveEverywhere,
  unlinkProviders,
  useProvidersLinked,
} from "./linkedProviders";
import { models, setCliEnabled, useDisabledClis } from "./models";
import { allProviderLabels, setProviderLabels, useProviderLabels } from "./prefs";
import { dismiss, notify } from "./notifications";
import { PlanLabel } from "./PlanLabel";
import {
  accountLabel,
  kindOf,
  logoOf,
  loadProviders,
  useProviders,
  versionOf,
  versions,
  withVersion,
} from "./providers";
import { extraAccounts, SeveralAccountsMark } from "./SeveralAccounts";
import { age, backendLogos, SettingsNav, settingsNames } from "./Sidebar";
import { AboutSettings } from "./settings/AboutSettings";
import { AccessibilitySettings } from "./settings/AccessibilitySettings";
import { BrowserSettings } from "./settings/BrowserSettings";
import { AppearanceSettings } from "./settings/AppearanceSettings";
import { BetaSettings } from "./settings/BetaSettings";
import { useProfile } from "./profile";
import { ConnectionSettings } from "./settings/ConnectionSettings";
import { ParallaxConnectSettings } from "./settings/ParallaxConnectSettings";
import { SharingSettings } from "./settings/SharingSettings";
import { DeviceSettings } from "./settings/DeviceSettings";
import { GeneralSettings } from "./settings/GeneralSettings";
import { KeybindSettings } from "./settings/KeybindSettings";
import {
  ConfirmRemove,
  field,
  HostPicker,
  ListHeading,
  ListItem,
  ListPane,
  moveTab,
  outlineButton,
  PageTitle,
  primaryButton,
  quietButton,
  Row,
  rowField,
  Section,
  settingRow,
  StatusDot,
  Switch,
} from "./settings/parts";
import { ComputerSettings } from "./settings/ComputerSettings";
import {
  accountsError,
  capitalized,
  cliInfo,
  instanceStatus,
  providerNames,
} from "./settings/shared";
import { AddHubDialog, HubsSection } from "./settings/HubSettings";
import { Leaving, useEscape, useLeaving, type Leave } from "./settings/leaving";
import { OrchestratorSettings } from "./settings/OrchestratorSettings";
import { ProjectSettings } from "./settings/ProjectSettings";
import { ProviderModels } from "./settings/ProviderModels";
import { ScheduleSettings } from "./settings/ScheduleSettings";
import { IssueTrackerSettings } from "./settings/IssueTrackerSettings";
import { SecretSettings } from "./settings/SecretSettings";
import { SourceControlSettings } from "./settings/SourceControlSettings";
import { StorageSettings } from "./settings/StorageSettings";
import { ThreadSettings } from "./settings/ThreadSettings";
import { WorktreeSettings } from "./settings/WorktreeSettings";
import type { ThreadsView } from "./threads";
import { Breadcrumb, IconButton, searchField, Segmented } from "./ui";
import { periods, UsageLines, useUsage, type Period } from "./Usage";
import { uuidv7 } from "./uuidv7";

// xterm.js is large, so it loads when a sign-in first opens.
const SignInTerminal = lazy(() =>
  import("./SignInTerminal").then((m) => ({ default: m.SignInTerminal })),
);

interface SettingsProps {
  section: SettingsSection;
  /** Every host's threads and orchestrators, as App loads them for the sidebar: Projects' and Orchestrators' lists. */
  listed: { host: Host; view: ThreadsView }[];
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  /** The host Source control or Issue trackers opens on, as Set up GitHub picks it (PLX-423). */
  sourceControlHost?: string;
  /** Opens Source control on a host, from Issue trackers' GitHub card. */
  onSourceControl: (hostId: string) => void;
  /** The host the window has open, which Settings > Providers opens on. */
  openHost: string;
  /** The setting search picked, scrolled to and flashed once it shows. */
  focus?: { anchor: string };
}

/**
 * Scrolls to the first shown element with `focus`'s `data-setting` and flashes it. A page that
 * loads its rows gets a second to show it.
 */
function useScrollTo(focus?: { anchor: string }) {
  useEffect(() => {
    if (!focus) return;
    let tries = 0;
    const timer = setInterval(() => {
      const found = [
        ...document.querySelectorAll<HTMLElement>(`[data-setting="${CSS.escape(focus.anchor)}"]`),
      ].find((e) => !e.closest("[hidden]"));
      if (!found && ++tries < 20) return;
      clearInterval(timer);
      found?.scrollIntoView?.({ block: "center" });
      found?.animate?.(
        [{ backgroundColor: "var(--selected)" }, { backgroundColor: "transparent" }],
        { duration: 1600, easing: "ease-out" },
      );
    }, 50);
    return () => clearInterval(timer);
  }, [focus]);
}

/**
 * Settings as a modal window floating over the app, which shows blurred around it: SettingsNav on
 * the left, and the section under its breadcrumb and Close on the right. Opens when mounted;
 * Close and Escape call `onClose`.
 */
export function SettingsDialog({
  onSection,
  onClose,
  leaveRef,
  ...props
}: SettingsProps & {
  /** Opens a section, scrolled to the setting with `anchor` as its `data-setting`. */
  onSection: (section: SettingsSection, anchor?: string) => void;
  onClose: () => void;
  /** Set to what leaves the page it shows, for the app's own ways to, such as a shortcut. */
  leaveRef?: Ref<Leave>;
}) {
  const profile = useProfile();
  const showConnect = !!profile && !window.parallax.web && !window.parallax.computers;
  const section =
    props.section === "parallaxConnect" && !showConnect ? "connections" : props.section;
  const dialog = useRef<HTMLDialogElement>(null);
  const saved = useRef<() => Promise<boolean>>(undefined);
  const { leave, asking } = useLeaving(
    // A field holding something it can't save, such as a number out of range, isn't saved either.
    () =>
      saved.current &&
      (async () =>
        (await saved.current?.()) !== false &&
        !dialog.current?.querySelector('[data-unsaved="draft"]')),
    () => dialog.current?.querySelector<HTMLElement>("[data-unsaved]")?.focus(),
  );
  const leaving = {
    leave,
    watch: (next: typeof saved.current) => {
      saved.current = next;
    },
  };
  useImperativeHandle(leaveRef, () => leave);
  const close = () => leave(onClose);
  const go = (section: SettingsSection, anchor?: string) => leave(() => onSection(section, anchor));
  useEscape(dialog, close);
  useEffect(() => {
    const d = dialog.current;
    if (!d || d.open) return;
    d.showModal();
    // The window, not its search box, takes focus: `/` focuses the box.
    d.focus();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={t("Settings")}
      tabIndex={-1}
      closedby="none"
      // Where a browser doesn't know `closedby`.
      onCancel={(e) => {
        // React passes a dialog's cancel up to the dialogs around it: Escape in one opened from
        // Settings closes only that one.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        close();
      }}
      // Clipped, not hidden, so it can't scroll: a focused control positioned against it, such as
      // a segmented control's sr-only radio, would scroll it and slide its contents out of view.
      className="settings-dialog m-auto h-[calc(100vh-6rem)] max-h-none w-[calc(100vw-12rem)] max-w-[90rem] overflow-clip rounded-xl border border-border bg-background p-0 text-foreground shadow-composer outline-none backdrop:bg-black/40 open:flex"
    >
      <nav
        aria-label={t("Settings sections")}
        className="flex w-64 shrink-0 flex-col border-r border-border/50 bg-surface pt-3"
      >
        <SettingsNav section={section} onSection={go} showConnect={showConnect} />
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border/50 pr-3 pl-6">
          <Breadcrumb items={[{ label: t("Settings") }, { label: t(settingsNames[section]) }]} />
          <div className="ml-auto">
            <IconButton label={t("Close settings")} onClick={close}>
              <X aria-hidden />
            </IconButton>
          </div>
        </div>
        <Leaving value={leaving}>
          <Settings {...props} section={section} onSection={go} />
        </Leaving>
      </div>
      {asking}
    </dialog>
  );
}

/** The Settings page body. SettingsNav picks the section, or its search a setting. */
export function Settings({
  section,
  onSection,
  listed,
  theme,
  onThemeChange,
  sourceControlHost,
  onSourceControl,
  openHost,
  focus,
}: SettingsProps & { onSection?: (section: SettingsSection) => void }) {
  useScrollTo(focus);
  // A list and its pane fill the page; everything else reads as one column.
  if (section === "providers" || section === "orchestrators")
    return (
      <div key={section} className="min-h-0 flex-1 overflow-hidden">
        {section === "providers" ? (
          <ProvidersSettings openHost={openHost} focus={focus} />
        ) : (
          <OrchestratorSettings listed={listed} focus={focus} />
        )}
      </div>
    );
  return (
    // Keyed by section, so each opens at its top.
    <div key={section} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-8 pt-8 pb-16">
        {section === "general" ? (
          <GeneralSettings />
        ) : section === "threads" ? (
          <ThreadSettings />
        ) : section === "appearance" ? (
          <AppearanceSettings theme={theme} onThemeChange={onThemeChange} />
        ) : section === "accessibility" ? (
          <AccessibilitySettings />
        ) : section === "browser" ? (
          <BrowserSettings />
        ) : section === "keybinds" ? (
          <KeybindSettings />
        ) : section === "devices" ? (
          <DeviceSettings />
        ) : section === "projects" ? (
          <ProjectSettings listed={listed} focus={focus} />
        ) : section === "sourceControl" ? (
          <SourceControlSettings key={sourceControlHost} hostId={sourceControlHost} />
        ) : section === "issueTrackers" ? (
          <IssueTrackerSettings
            key={sourceControlHost}
            hostId={sourceControlHost}
            onSourceControl={onSourceControl}
          />
        ) : section === "worktrees" ? (
          <WorktreeSettings onProjects={() => onSection?.("projects")} focus={focus} />
        ) : section === "computerUse" ? (
          <ComputerSettings />
        ) : section === "schedules" ? (
          <ScheduleSettings />
        ) : section === "secrets" ? (
          <SecretSettings />
        ) : section === "storage" ? (
          <StorageSettings />
        ) : section === "about" ? (
          <AboutSettings />
        ) : section === "beta" ? (
          <BetaSettings />
        ) : section === "parallaxConnect" ? (
          <ParallaxConnectSettings onComputers={() => onSection?.("connections")} />
        ) : section === "sharing" ? (
          <SharingSettings {...(onSection && { onSection })} />
        ) : (
          <ConnectionSettings />
        )}
      </div>
    </div>
  );
}

/** A CLI's state in a few words: "Signed in · Max", "Not signed in", "Not installed". */
function cliStatus(cli: DetectedCli): string {
  if (!cli.installed) return t("Not installed");
  if (cli.signedIn === false) return t("Not signed in");
  // plxd couldn't tell; its note says why.
  if (cli.signedIn !== true) return t("Sign-in unknown");
  // Plans come as the vendor writes them, such as Claude's "max".
  const plan = cli.plan && cli.plan[0]!.toUpperCase() + cli.plan.slice(1);
  return plan ? t("Signed in · {{plan}}", { plan }) : t("Signed in");
}

const cliTone = (cli: DetectedCli) => (!cli.installed ? "off" : cli.signedIn ? "on" : "warn");

/** "Checked just now", "Checked 12m ago". */
function checkedLabel(checkedAt: string): string {
  // `age` reads "now" in the user's language, so this asks the clock rather than its words.
  return Date.now() - Date.parse(checkedAt) < 60_000
    ? t("Checked just now")
    : t("Checked {{ago}} ago", { ago: age(checkedAt) });
}

/**
 * Settings > Providers: one host's vendor CLIs as a list, and the chosen one's account, usage,
 * API keys, and models. It opens on the host the window has open, whose providers the model picker
 * lists, and with more than one host, a picker chooses which.
 */
function ProvidersSettings({
  openHost,
  focus,
}: {
  openHost: string;
  /** The setting search picked: Hubs has its own entry to open. */
  focus?: { anchor: string };
}) {
  const hosts = useHosts();
  const [hostId, setHostId] = useState(openHost);
  const host = hosts.find((h) => h.id === hostId) ?? hosts[0]!;
  const picker = <HostPicker hosts={hosts} value={host.id} onChange={setHostId} always />;
  return <HostProviders key={host.id} host={host} picker={picker} focus={focus} />;
}

/**
 * One host's providers: its provider instances on a plxd with `providers`, else the CLIs an older
 * one detects.
 */
function HostProviders({
  host,
  picker,
  focus,
}: {
  host: Host;
  picker: ReactNode;
  focus?: { anchor: string };
}) {
  const connection = useShownConnection(host.id);
  return connection?.status === "connected" && "providers" in connection.capabilities ? (
    <HostInstances host={host} picker={picker} focus={focus} />
  ) : (
    <HostClis host={host} picker={picker} />
  );
}

/**
 * One host's providers on an older plxd: each CLI it detects there as a tab, and the chosen one's
 * pane. Loads once the host is connected; Refresh probes the CLIs again. Usage over the chosen
 * period and limits are kept live.
 */
function HostClis({ host, picker }: { host: Host; picker: ReactNode }) {
  const connection = useShownConnection(host.id);
  const connected = connection?.status === "connected";
  const connectedNow = useConnectedNow(host.id);
  const [detected, setDetected] = useState<DetectedCli[]>();
  const [checkedAt, setCheckedAt] = useState<string>();
  const [keys, setKeys] = useState<KeyAccount[]>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<CliKind>("claude");
  // The one sign-in terminal: main runs one per window.
  const [signingIn, setSigningIn] = useState<CliKind>();
  const [period, setPeriod] = useState<Period>("today");
  // By account id: a subscription's is its CLI's kind, the backend that runs it (0012).
  const usage = useUsage(host.id, connected);
  const tabs = useId();
  const off = useDisabledClis();

  // `accounts/list` may answer from plxd's cache; `accounts/refresh` always probes again. Keys
  // are listed again too, since another client may have changed them, and shown as soon as they
  // answer: the probe can take seconds, and a list held until then would undo an add or remove
  // made meanwhile.
  const load = useCallback(
    async (method: "accounts/list" | "accounts/refresh") => {
      setChecking(true);
      const [clis, keyList] = await Promise.all([
        window.parallax.request(host.id, method, {}),
        window.parallax.request(host.id, "accounts/keys/list", {}).then((answer) => {
          if ("result" in answer) setKeys(answer.result.accounts);
          return answer;
        }),
      ]);
      setChecking(false);
      if ("result" in clis) {
        setDetected(clis.result.clis);
        setCheckedAt(clis.result.checkedAt);
      }
      const failed = "error" in clis ? clis.error : "error" in keyList ? keyList.error : undefined;
      setError(failed && accountsError(failed));
      return "result" in clis ? clis.result.clis : undefined;
    },
    [host.id],
  );
  useEffect(() => {
    if (connectedNow) void load("accounts/list");
  }, [connectedNow, load]);

  const current = detected?.find((c) => c.cli === selected) ?? detected?.[0];

  return (
    <div className="mx-auto h-full max-w-5xl overflow-y-auto px-8 pt-8 pb-16">
      <PageTitle title={t("Providers")}>
        {t(
          "The AI subscriptions your agents run on. Sign in to each vendor's CLI on the host, or add an API key as a fallback. Turn one off to hide its models.",
        )}
      </PageTitle>
      <div className="mb-2 flex min-h-7 items-center justify-between gap-4">
        {picker}
        <div className="flex items-center gap-1 text-body text-muted-foreground">
          {checking ? t("Checking…") : checkedAt && checkedLabel(checkedAt)}
          <IconButton
            label={t("Refresh")}
            disabled={!connected || checking}
            onClick={() => void load("accounts/refresh")}
          >
            <RefreshCw aria-hidden className={checking ? "animate-spin" : undefined} />
          </IconButton>
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-3 text-body text-danger">
          {error}
        </p>
      )}
      {!connected || !current ? (
        <>
          <p className="mb-8 rounded-xl border border-border bg-surface px-4 py-3 text-body text-muted-foreground">
            {!connected
              ? connection
                ? statusLabel(connection)
                : t("Connecting…")
              : error
                ? t("Couldn't check this host's CLIs.")
                : t("Checking…")}
          </p>
          {/* The CLIs failed but the keys answered: they can still be seen and removed. */}
          {connected && !!keys?.length && (
            <Section title={t("API keys")}>
              {keys.map((account) => (
                <KeyRow
                  key={account.id}
                  hostId={host.id}
                  account={account}
                  usage={usage && <UsageLines usage={usage.get(account.id)} period={period} />}
                  onRemoved={() => setKeys((all) => all?.filter((k) => k.id !== account.id))}
                />
              ))}
            </Section>
          )}
        </>
      ) : (
        // Stacked until there's room for the list beside the pane.
        <div className="@container">
          <div className="grid gap-6 @2xl:grid-cols-[17rem_minmax(0,1fr)] @2xl:items-start">
            <div
              role="tablist"
              aria-label={t("Providers")}
              aria-orientation="vertical"
              onKeyDown={moveTab}
              className="flex flex-col gap-0.5 rounded-xl border border-border bg-surface p-1"
            >
              {detected!.map((cli) => {
                const Logo = backendLogos[cli.cli];
                const on = cli === current;
                const name = cliInfo[cli.cli]?.name ?? cli.cli;
                const enabled = !off.includes(cli.cli);
                return (
                  <button
                    key={cli.cli}
                    id={`${tabs}-${cli.cli}`}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-controls={`${tabs}-${cli.cli}-pane`}
                    tabIndex={on ? 0 : -1}
                    onClick={() => setSelected(cli.cli)}
                    className={`flex items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-hover aria-selected:bg-selected ${enabled ? "" : "opacity-60"}`}
                  >
                    {Logo && <Logo className="mt-0.5 size-4 shrink-0" />}
                    <span className="min-w-0">
                      <span className="flex items-baseline gap-2">
                        <span className="shrink-0 text-body font-medium">{name}</span>
                        {cli.version && (
                          <span className="truncate font-mono text-meta text-faint-foreground">
                            {cli.version}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 text-body text-muted-foreground">
                        <StatusDot tone={enabled ? cliTone(cli) : "off"} />
                        {enabled ? cliStatus(cli) : t("Off")}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {/* Every pane stays mounted, so a sign-in outlives a switch to another tab. */}
            {detected!.map((cli) => (
              <ProviderPane
                key={cli.cli}
                id={`${tabs}-${cli.cli}-pane`}
                tabId={`${tabs}-${cli.cli}`}
                hidden={cli !== current}
                signingIn={signingIn === cli.cli}
                onSignIn={(open) => setSigningIn(open ? cli.cli : undefined)}
                hostId={host.id}
                cli={cli}
                usage={usage}
                period={period}
                onPeriod={setPeriod}
                keys={keys}
                onKeys={setKeys}
                onSignedIn={() =>
                  void load("accounts/refresh").then((clis) => {
                    // Sign in's terminal ended: news only if it signed in (PLX-507).
                    if (clis?.find((c) => c.cli === cli.cli)?.signedIn)
                      notify({
                        key: `provider/${host.id}/${cli.cli}`,
                        tone: "success",
                        title: t("Signed in to {{name}}", {
                          name: cliInfo[cli.cli]?.name ?? cli.cli,
                        }),
                      });
                  })
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** What a provider's pane gets from its list, beside the CLI or instance it shows. */
type PaneProps = {
  id: string;
  tabId: string;
  hidden: boolean;
  /** Whether its sign-in terminal is open. */
  signingIn: boolean;
  /** Opens its sign-in terminal, closing any other, or closes it. */
  onSignIn: (open: boolean) => void;
  hostId: string;
  usage?: ReadonlyMap<string, AccountUsage>;
  period: Period;
  onPeriod: (period: Period) => void;
  keys?: KeyAccount[];
  onKeys: (update: (keys?: KeyAccount[]) => KeyAccount[] | undefined) => void;
  onSignedIn: () => void;
};

/**
 * A CLI's pane, `hidden` unless its tab is chosen: its account, with Sign in (in a terminal under it, after which the CLIs
 * are probed again with `onSignedIn`) or Install; its usage over `period`; the API keys for its
 * provider, which can be added and removed; and the models Parallax runs on it.
 */
function ProviderPane({
  id,
  tabId,
  hidden,
  signingIn,
  onSignIn,
  hostId,
  cli,
  usage,
  period,
  onPeriod,
  keys,
  onKeys,
  onSignedIn,
}: PaneProps & { cli: DetectedCli }) {
  const info = cliInfo[cli.cli];
  const name = info?.name ?? cli.cli;
  const Logo = backendLogos[cli.cli];
  const keyProvider = info?.keyProvider;
  const offered = models.filter((m) => m.provider === cli.cli);
  const off = useDisabledClis();
  const enabled = !off.includes(cli.cli);
  // One provider stays on, so a new thread always has one to start on.
  const last = enabled && Object.keys(cliInfo).every((c) => c === cli.cli || off.includes(c));

  let action: ReactNode;
  if (!cli.installed)
    action = info && (
      <a
        href={info.install}
        target="_blank"
        rel="noreferrer"
        className={`${quietButton} flex shrink-0 items-center gap-1 [&_svg]:size-3.5`}
      >
        {t("Install")}
        <ArrowUpRight aria-hidden />
      </a>
    );
  else if (cli.signedIn !== true && info && !signingIn)
    action = (
      <button
        type="button"
        aria-label={t("Sign in to {{name}}", { name })}
        onClick={() => onSignIn(true)}
        className={`${quietButton} -my-1 shrink-0`}
      >
        {t("Sign in")}
      </button>
    );

  return (
    <div id={id} role="tabpanel" aria-labelledby={tabId} hidden={hidden} className="min-w-0">
      <div className="mb-5 flex items-center gap-2.5">
        {Logo && <Logo className="size-5 shrink-0" />}
        <h2 className="text-reading font-semibold">{name}</h2>
        {cli.version && (
          <span className="truncate font-mono text-meta text-muted-foreground">{cli.version}</span>
        )}
        <label
          className="ml-auto flex items-center gap-2 text-body text-muted-foreground"
          title={last ? t("One provider stays on, for new threads.") : undefined}
        >
          {enabled ? t("On") : t("Off")}
          <Switch
            label={t("Use {{name}}", { name })}
            checked={enabled}
            disabled={last}
            onChange={(next) => setCliEnabled(cli.cli, next)}
          />
        </label>
      </div>
      {!enabled && (
        <p className="mb-5 rounded-xl border border-border bg-surface px-4 py-3 text-body text-muted-foreground">
          {t(
            "Off on this computer: new threads and model menus leave out {{name}}'s models. Threads already on {{name}} keep running.",
            { name },
          )}
        </p>
      )}
      <Section title={t("Status")}>
        <div className={settingRow}>
          <div className="min-w-0">
            <span className="block truncate text-body font-medium">{cliStatus(cli)}</span>
            {!cli.installed ? (
              <span className="block truncate text-body text-muted-foreground">
                {t("Install {{name}} on this host, then refresh.", { name })}
              </span>
            ) : (
              cli.signedIn === undefined &&
              cli.note && <span className="block text-body text-muted-foreground">{cli.note}</span>
            )}
          </div>
          {action}
        </div>
        {signingIn && (
          <Suspense>
            <SignInTerminal
              target={{ hostId, cli: cli.cli }}
              name={name}
              onExit={onSignedIn}
              onClose={() => onSignIn(false)}
            />
          </Suspense>
        )}
      </Section>
      {cli.installed && (
        <Section title={t("Runtime")}>
          <div className={settingRow}>
            <div className="min-w-0">
              <span className="block text-body font-medium">{t("Binary")}</span>
              <span className="block text-body text-muted-foreground">
                {t("The {{name}} CLI plxd found on this host's PATH, which runs your agents.", {
                  name,
                })}
              </span>
            </div>
            <span
              className="max-w-[50%] truncate font-mono text-meta text-muted-foreground"
              title={cli.path}
            >
              {cli.path ?? t("Unknown")}
            </span>
          </div>
          {/* A newer plxd may send kinds this doesn't know, which say nothing here. */}
          {(cli.authKind === "subscription" || cli.authKind === "apiKey") && (
            <div className={settingRow}>
              <span className="text-body font-medium">{t("Signed in with")}</span>
              <span className="text-body text-muted-foreground">
                {cli.authKind === "subscription" ? t("A subscription") : t("An API key")}
              </span>
            </div>
          )}
        </Section>
      )}
      {usage && <UsageSection usage={usage.get(cli.cli)} period={period} onPeriod={onPeriod} />}
      {keyProvider && keys && (
        <KeysSection
          hostId={hostId}
          provider={keyProvider}
          keys={keys}
          onKeys={onKeys}
          usage={usage}
          period={period}
        />
      )}
      <Section title={t("Models")}>
        {offered.length ? (
          offered.map((m) => (
            <div key={m.id} className={settingRow}>
              <span className="truncate text-body">{m.name}</span>
              <span className="truncate font-mono text-meta text-faint-foreground">{m.id}</span>
            </div>
          ))
        ) : (
          <p className={`${settingRow} text-body text-muted-foreground`}>
            {t("Parallax doesn't run {{name}} models yet.", { name })}
          </p>
        )}
      </Section>
    </div>
  );
}

/** The kinds Install puts on a host: with the vendor's own script (main's terminal.ts), or Cursor's SDK with plxd. */
const installable = new Set([
  "cursor",
  "claude",
  "codex",
  "pi",
  "opencode",
  "grokBuild",
  "hermes",
  "antigravity",
  "ollamaCloud",
]);

/** The dot before a row's state: only when it needs the user. */
const instanceTone = (info: ProviderInfo) =>
  !info.installed || info.signedIn === false ? "error" : undefined;

/** The Hubs entry's id in the provider list, which no instance's can be: its ids are lowercase. */
const hubsTab = "#hubs";

/**
 * One host's provider instances (`providers/list`), filling the page: the host and Refresh across
 * the top, the instances on the left, by what they need, with a search, a filter by label, and Add
 * provider, and the chosen one's pane on the right. Without instances, it offers Add provider. On a
 * plxd with `hubs`, its hubs (0089) have their own entry under the list (HubsSection), and their
 * own instances stay out of it, since only the hub edits them.
 */
function HostInstances({
  host,
  picker,
  focus,
}: {
  host: Host;
  picker: ReactNode;
  focus?: { anchor: string };
}) {
  const providers = useProviders(host.id);
  const linkOn = useProvidersLinked();
  const connection = useShownConnection(host.id);
  const hubsOn = connection?.status === "connected" && "hubs" in connection.capabilities;
  const connectedNow = useConnectedNow(host.id);
  const hubs = useHubs(host.id);
  const hosts = useHosts();
  const [addingHub, setAddingHub] = useState(false);
  // Why the host's hubs couldn't be listed, which the Hubs card says.
  const [hubsError, setHubsError] = useState<string>();
  // The hub whose page shows under its row.
  const [openHub, setOpenHub] = useState<string>();
  const [keys, setKeys] = useState<KeyAccount[]>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState("claude");
  // The one sign-in terminal: main runs one per window.
  const [signingIn, setSigningIn] = useState<string>();
  const [adding, setAdding] = useState(false);
  // The instance Remove is asking about, until it's removed or Cancel.
  const [confirming, setConfirming] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [period, setPeriod] = useState<Period>("today");
  const usage = useUsage(host.id, true);
  const tabs = useId();
  const hubsSection = useId();

  const loadKeys = useCallback(async () => {
    const answer = await window.parallax.request(host.id, "accounts/keys/list", {});
    if ("result" in answer) setKeys(answer.result.accounts);
    return "error" in answer ? accountsError(answer.error) : undefined;
  }, [host.id]);
  useEffect(() => {
    if (!connectedNow) return;
    let live = true;
    void Promise.all([
      loadProviders(host.id),
      loadKeys(),
      hubsOn ? loadHubs(host.id) : undefined,
    ]).then((errors) => {
      if (!live) return;
      setError(errors.find(Boolean));
      setHubsError(errors[2]);
    });
    return () => {
      live = false;
    };
  }, [host.id, loadKeys, hubsOn, connectedNow]);
  const refresh = async () => {
    setChecking(true);
    const errors = await Promise.all([
      loadProviders(host.id, true),
      loadKeys(),
      hubsOn ? loadHubs(host.id, true) : undefined,
    ]);
    setChecking(false);
    setError(errors.find(Boolean));
    setHubsError(errors[2]);
  };

  useEffect(() => {
    if (!focus) return;
    if (focus.anchor === "hubs") setSelected(hubsTab);
    // Anything else search picks is in a provider's pane.
    else setSelected((was) => (was === hubsTab ? "claude" : was));
  }, [focus]);
  const list = providers?.providers.filter((p) => !p.hub);
  const showingHubs = hubsOn && selected === hubsTab;
  const current = list?.find((p) => p.instance.id === selected) ?? list?.[0];
  const chosenTab = current?.instance.id;
  const chosenName = current?.instance.name;
  // Another account of a kind the host already has, which gets a warning mark (0088).
  const extra = extraAccounts(list?.map((p) => p.instance) ?? []);
  // The several-accounts warning's way to a hub: the first one's page, or Add hub.
  const openHubs = hubsOn
    ? () => {
        if (!hubs?.[0]) return setAddingHub(true);
        setOpenHub(hubs[0].id);
        setSelected(hubsTab);
      }
    : undefined;
  const asking = confirming !== undefined && confirming === chosenTab;
  const remove = async (id: string) => {
    const name = list?.find((p) => p.instance.id === id)?.instance.name ?? t("the provider");
    setRemoving(true);
    const failed = await removeEverywhere(host.id, id);
    // Gone from the list, its pane goes too, and the next one is chosen.
    setRemoving(false);
    setConfirming(undefined);
    if (failed)
      notify({ tone: "error", title: t("Couldn't remove {{name}}", { name }), body: failed });
  };
  const on = list?.filter((p) => p.instance.enabled) ?? [];
  const labels = useProviderLabels();
  const labelsOf = (id: string) => labels[`${host.id}/${id}`] ?? [];
  const known = allProviderLabels(labels);
  const [query, setQuery] = useState("");
  const [labelFilter, setLabelFilter] = useState<string>();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = list?.filter((info) => {
    const { instance } = info;
    const own = labelsOf(instance.id);
    const text =
      `${instance.name} ${kindOf(instance.kind).name} ${info.account ?? ""} ${own.join(" ")}`.toLowerCase();
    return (
      words.every((word) => text.includes(word)) && (!labelFilter || own.includes(labelFilter))
    );
  });
  // Whose attention each needs: what's on and can't run, then what's on, then what's off.
  const groups: [string, ProviderInfo[]][] = [
    [t("Needs attention"), found?.filter((p) => p.instance.enabled && instanceTone(p)) ?? []],
    [t("Ready"), found?.filter((p) => p.instance.enabled && !instanceTone(p)) ?? []],
    [t("Off"), found?.filter((p) => !p.instance.enabled) ?? []],
  ];

  const bar = (
    <>
      <div className="text-reading">{picker}</div>
      <button
        type="button"
        aria-label={t("Refresh")}
        disabled={checking}
        onClick={() => void refresh()}
        className="ml-auto flex items-center gap-1.5 rounded-md px-1.5 py-1 text-body text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
      >
        <RefreshCw aria-hidden className={checking ? "animate-spin" : undefined} />
        {checking ? t("Checking…") : providers && checkedLabel(providers.checkedAt)}
      </button>
      {/* Linked, it stays until it's turned off, even with one computer left. */}
      {(hosts.length > 1 || linkOn) && (
        <div className="-mx-1 basis-full overflow-hidden rounded-xl border border-border/40">
          <Row
            title={t("Link providers across computers")}
            description={
              linkOn
                ? t(
                    "Every computer uses the same providers. API keys and sign-ins stay on each computer.",
                  )
                : t(
                    "Use {{host}}'s providers on every computer. Any others are turned off, not removed. API keys and sign-ins stay on each computer.",
                    { host: host.name },
                  )
            }
          >
            <Switch
              label={t("Link providers across computers")}
              checked={linkOn}
              disabled={!linkOn && !canLink(list ?? [])}
              onChange={(next) => void (next ? linkProviders(host.id) : unlinkProviders())}
            />
          </Row>
        </div>
      )}
      {error && (
        <p role="alert" className="basis-full text-body text-danger">
          {error}
        </p>
      )}
    </>
  );
  const dialogs = (
    <>
      {adding && list && (
        <AddProviderDialog
          hostId={host.id}
          hostName={host.name}
          instances={list.map((p) => p.instance)}
          taken={providers?.providers.map((p) => p.instance.id) ?? []}
          onAdded={setSelected}
          onClose={() => setAdding(false)}
          onHubs={openHubs}
        />
      )}
      {addingHub && (
        <AddHubDialog hosts={hosts} onAdded={setOpenHub} onClose={() => setAddingHub(false)} />
      )}
    </>
  );
  const hubsList = hubsOn && (
    <div className="mt-auto border-t border-border/40 py-2">
      <ListItem
        chosen={showingHubs}
        onClick={() => setSelected(hubsTab)}
        icon={<Layers aria-hidden className="text-faint-foreground" />}
        title={t("Hubs")}
        detail={
          hubs?.length
            ? t("{{count}} on this host", { count: hubs.length })
            : t("Run agents through a proxy")
        }
      />
    </div>
  );
  const hubsPane = hubsOn && (
    <div hidden={!showingHubs} className="mx-auto max-w-3xl px-8 pt-8 pb-16">
      <HubsSection
        id={hubsSection}
        hostId={host.id}
        hubs={hubs}
        error={hubsError}
        open={openHub}
        onOpen={setOpenHub}
        onAdd={() => setAddingHub(true)}
      />
    </div>
  );

  return (
    <ListPane
      bar={bar}
      list={
        <>
          <div className="flex items-center gap-1 px-3 pt-3 pb-1">
            <label className={`${searchField} min-w-0 flex-1`}>
              <Search aria-hidden className="size-4 shrink-0 text-faint-foreground" />
              <input
                type="search"
                aria-label={t("Search providers")}
                placeholder={t("Search")}
                value={query}
                spellCheck={false}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || !query) return;
                  // Clearing it leaves Settings open; Escape again closes it.
                  e.preventDefault();
                  setQuery("");
                }}
                className="min-w-0 flex-1 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
              />
            </label>
            <IconButton label={t("Add provider")} onClick={() => setAdding(true)}>
              <Plus aria-hidden />
            </IconButton>
          </div>
          {known.length > 0 && (
            <div
              className="flex flex-wrap gap-1 px-4 py-1"
              role="group"
              aria-label={t("Filter by label")}
            >
              {known.map((label) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={labelFilter === label}
                  onClick={() => setLabelFilter(labelFilter === label ? undefined : label)}
                  className="rounded-full border border-border/40 px-2 py-0.5 text-caption text-muted-foreground hover:bg-hover aria-pressed:border-accent aria-pressed:text-foreground"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div
            role="tablist"
            aria-label={t("Providers")}
            aria-orientation="vertical"
            onKeyDown={moveTab}
          >
            {groups.map(
              ([group, rows]) =>
                rows.length > 0 && (
                  <div key={group}>
                    <ListHeading>{group}</ListHeading>
                    {rows.map((info) => {
                      const { instance } = info;
                      const Logo = logoOf(instance);
                      const tone = instanceTone(info);
                      const own = labelsOf(instance.id);
                      return (
                        <div key={instance.id} className="relative">
                          <ListItem
                            id={`${tabs}-${instance.id}`}
                            controls={`${tabs}-${instance.id}-pane`}
                            chosen={info === current && !showingHubs}
                            onClick={() => setSelected(instance.id)}
                            off={!instance.enabled}
                            icon={<Logo />}
                            title={accountLabel(info)}
                            detail={
                              <>
                                <span className="flex min-h-5 items-center gap-1.5">
                                  {instance.enabled && tone && <StatusDot tone={tone} />}
                                  <span className="line-clamp-2 min-w-0">
                                    {instance.enabled ? instanceStatus(info) : t("Off")}
                                  </span>
                                  {instance.enabled && <InstancePlan info={info} />}
                                </span>
                                {own.length > 0 && (
                                  <span className="mt-1 flex flex-wrap gap-1">
                                    {own.map((label) => (
                                      <span
                                        key={label}
                                        className="rounded-full bg-hover px-1.5 text-caption text-muted-foreground"
                                      >
                                        {label}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              </>
                            }
                          />
                          {extra.has(instance.id) && (
                            <span className="absolute top-2 right-4">
                              <SeveralAccountsMark onHubs={openHubs} />
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ),
            )}
            {list && found?.length === 0 && (
              <p className="px-4 py-3 text-meta text-faint-foreground">
                {list.length ? t("No providers match.") : t("None on this host yet.")}
              </p>
            )}
          </div>
          {hubsList}
        </>
      }
    >
      {dialogs}
      {!list || !current ? (
        <div
          className="flex flex-col items-center gap-3 px-8 py-16 text-center text-body text-muted-foreground"
          hidden={showingHubs}
        >
          {!list ? (
            error ? (
              t("Couldn't list this host's providers.")
            ) : (
              t("Checking…")
            )
          ) : (
            <>
              <p>
                {hubs?.length
                  ? t(
                      "{{host}} runs threads on its hubs below. Add an agent or a model service to run them on it directly too.",
                      { host: host.name },
                    )
                  : t(
                      "No providers on {{host}} yet. Add an agent or a model service for threads to run on.",
                      { host: host.name },
                    )}
              </p>
              <button type="button" onClick={() => setAdding(true)} className={primaryButton}>
                {t("Add provider")}
              </button>
            </>
          )}
        </div>
      ) : (
        // Every pane stays mounted, so a sign-in outlives a switch to another tab.
        list.map((info) => (
          <InstancePane
            key={info.instance.id}
            id={`${tabs}-${info.instance.id}-pane`}
            tabId={`${tabs}-${info.instance.id}`}
            hidden={info !== current || showingHubs}
            signingIn={signingIn === info.instance.id}
            onSignIn={(open) => setSigningIn(open ? info.instance.id : undefined)}
            hostId={host.id}
            info={info}
            usage={usage}
            period={period}
            onPeriod={setPeriod}
            keys={keys}
            onKeys={setKeys}
            onSignedIn={() => void loadProviders(host.id, true)}
            onRemove={() => setConfirming(info.instance.id)}
            lastOn={info.instance.enabled && on.length === 1}
            removal={
              asking &&
              info === current && (
                <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-body text-muted-foreground">
                  <span className="min-w-0 flex-1">
                    {isListed(chosenTab) ? (
                      <Trans values={{ name: chosenName }}>
                        Remove <span className="font-medium text-foreground">{"{{name}}"}</span>?
                        Its settings and secrets leave every connected computer; its threads keep
                        their transcripts.
                      </Trans>
                    ) : (
                      <Trans values={{ name: chosenName }}>
                        Remove <span className="font-medium text-foreground">{"{{name}}"}</span>?
                        Its settings and secrets leave this host; its threads keep their
                        transcripts.
                      </Trans>
                    )}
                  </span>
                  <ConfirmRemove
                    disabled={removing}
                    onRemove={() => void remove(chosenTab!)}
                    onCancel={() => setConfirming(undefined)}
                  />
                </div>
              )
            }
          />
        ))
      )}
      {hubsPane}
    </ListPane>
  );
}

/**
 * A text field that saves its value on blur or Enter, when it changed. A `required` one that's
 * emptied goes back to `value`.
 */
function SavedField({
  value,
  onSave,
  ...props
}: {
  value: string;
  onSave: (value: string) => void;
} & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      // A new value, once saved, is the field's again.
      key={value}
      defaultValue={value}
      spellCheck={false}
      autoComplete="off"
      className={rowField}
      onBlur={(e) => {
        const next = e.target.value;
        if (next === value) return;
        if (props.required && !next.trim()) e.target.value = value;
        else onSave(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      {...props}
    />
  );
}

/** A field's words as arguments, split on spaces. ponytail: no quoting, so no argument has a space. */
const argsOf = (text: string) => text.split(/\s+/).filter(Boolean);

/** A card of rows with no title over it, named `label`. */
function Card({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="mb-8">
      <div className="rounded-xl border border-border bg-surface">{children}</div>
    </section>
  );
}

/**
 * An instance's labels, kept on this computer to tell providers apart: each with Remove, and a field
 * that adds one on Enter, offering those other instances have.
 */
function ProviderLabels({ hostId, instance }: { hostId: string; instance: string }) {
  const all = useProviderLabels();
  const own = all[`${hostId}/${instance}`] ?? [];
  const suggestions = useId();
  const [text, setText] = useState("");
  const add = () => {
    const label = text.trim();
    if (label && !own.includes(label)) setProviderLabels(hostId, instance, [...own, label]);
    setText("");
  };
  return (
    <div data-setting="labels" className="-ml-2 mt-2 flex flex-wrap items-center gap-1.5">
      {own.map((label) => (
        <span
          key={label}
          className="flex items-center gap-1 rounded-full bg-hover py-0.5 pr-1 pl-2.5 text-meta text-foreground"
        >
          {label}
          <button
            type="button"
            aria-label={t("Remove the label {{label}}", { label })}
            onClick={() =>
              setProviderLabels(
                hostId,
                instance,
                own.filter((each) => each !== label),
              )
            }
            className="grid size-4 place-items-center rounded-full text-faint-foreground hover:bg-selected hover:text-foreground [&_svg]:size-3"
          >
            <X aria-hidden />
          </button>
        </span>
      ))}
      <input
        aria-label={t("Add a label")}
        placeholder={t("+ Add label")}
        list={suggestions}
        value={text}
        maxLength={24}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setText(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape" && text) {
            // Not Settings' too.
            e.preventDefault();
            setText("");
          }
        }}
        className="w-24 rounded-full border border-transparent bg-transparent hover:border-border/40 focus:border-border px-2 py-0.5 text-meta placeholder:text-faint-foreground focus:w-32"
      />
      <datalist id={suggestions}>
        {allProviderLabels(all)
          .filter((label) => !own.includes(label))
          .map((label) => (
            <option key={label} value={label} />
          ))}
      </datalist>
    </div>
  );
}

/** The plan an instance is signed in on, if it reports one. */
function InstancePlan({ info }: { info: ProviderInfo }) {
  if (info.signedIn !== true || !info.plan) return null;
  return <PlanLabel kind={info.instance.kind} plan={info.plan} />;
}

/**
 * A provider instance's pane, `hidden` unless its tab is chosen: its name, edited in place, its
 * labels, its switch, and Remove, with `removal` under them while Remove asks; its account and plan,
 * and Sign in, or Re-authenticate once signed in (in a terminal under it, after which the instances
 * are probed again with `onSignedIn`); how it runs, with its version for a kind that has more than one; its variables;
 * its models; and Claude's and Codex's usage and API keys. An agent Parallax knows how to install
 * (Cursor, Claude Code, Codex, Pi, OpenCode, Grok Build, Hermes, Antigravity) offers Install in
 * place of its account while it isn't installed: Cursor's SDK through plxd and Pi and OpenCode
 * with npm, in the background, the others in the same terminal. Each change saves the instance on
 * the host.
 */
function InstancePane({
  id,
  tabId,
  hidden,
  signingIn,
  onSignIn,
  hostId,
  info,
  usage,
  period,
  onPeriod,
  keys,
  onKeys,
  onSignedIn,
  onRemove,
  lastOn,
  removal,
}: PaneProps & {
  info: ProviderInfo;
  onRemove: () => void;
  /** Whether it's the host's one enabled instance, which stays on for new threads. */
  lastOn: boolean;
  removal: ReactNode;
}) {
  const { instance } = info;
  const kind = kindOf(instance.kind);
  const KindLogo = logoOf(instance);
  const homeVar = HOME_VARS[instance.kind];
  const choices = versions[instance.kind];
  const version = versionOf(instance);
  // The host's keys are for its Claude Code and Codex, the instances named for their kind.
  const keyProvider = instance.id === instance.kind ? cliInfo[instance.id]?.keyProvider : undefined;
  // Its failures replace each other, and the sign-in notice that follows them. Trying again
  // closes the last one, as `retry` does.
  const failed = (title: string, body: string) =>
    notify({ key: `provider/${hostId}/${instance.id}`, tone: "error", title, body });
  const retry = () => dismiss(`provider/${hostId}/${instance.id}`);
  // Whether the open terminal installs the CLI rather than signs in. Kept from when it opened, so
  // an install that ends and finds the CLI doesn't turn into a sign-in.
  const [installing, setInstalling] = useState(false);
  // An npm install running in the background.
  const [npmInstalling, setNpmInstalling] = useState(false);
  const npmPackage = NPM_INSTALLS[instance.kind];
  // ponytail: this computer's OS, which an SSH host's may not be; main runs the host's own.
  const npmLine = npmPackage && npmInstallLine(npmPackage, window.parallax.platform === "win32");
  const install = async () => {
    const cursor = instance.kind === "cursor";
    // Another computer, paired on the LAN or reached through the account or the tailnet, installs
    // in a terminal on its own plxd (PLX-641, 0091).
    const elsewhere = /^(lan|account|tailnet):/.test(hostId);
    if ((!npmPackage && !cursor) || (!cursor && elsewhere)) {
      setInstalling(true);
      return onSignIn(true);
    }
    retry();
    setNpmInstalling(true);
    // plxd installs Cursor's SDK in the background and reports it `installing` until it's done.
    let problem: string | undefined;
    if (cursor) {
      const answer = await window.parallax.request(hostId, "cursor/install", {});
      if ("error" in answer) problem = describeError(answer.error);
    } else problem = await window.parallax.install(hostId, instance.kind);
    setNpmInstalling(false);
    if (problem) failed(t("Couldn't install {{name}}", { name: instance.name }), problem);
    else onSignedIn();
  };
  // While it installs, plxd probes it again on each list, so the list shows when it ends.
  useEffect(() => {
    if (!info.installing) return;
    const timer = setInterval(() => void loadProviders(hostId), 2000);
    return () => clearInterval(timer);
  }, [info.installing, hostId]);
  const busy = npmInstalling || info.installing === true;
  // Pi's installer puts `pi` on the host, which a 0.x instance's PI_ACP_PI_COMMAND doesn't run.
  const piCommand = instance.env.find((v) => v.name === "PI_ACP_PI_COMMAND")?.value ?? "pi";
  // Ollama Cloud's runtime stays out of sight, unless it is one from before 0070 on Claude Code.
  const ollamaCloud =
    instance.kind === "ollamaCloud" && !instance.env.some((v) => v.name === "ANTHROPIC_BASE_URL");
  const canInstall =
    !info.installed &&
    installable.has(instance.kind) &&
    (instance.kind !== "ollamaCloud" || ollamaCloud) &&
    !instance.program &&
    (instance.kind !== "pi" || piCommand === "pi");
  const save = async (change: Partial<ProviderInstance>) => {
    retry();
    const problem = await saveEverywhere(hostId, { ...instance, ...change });
    if (problem) failed(t("Couldn't save {{name}}", { name: instance.name }), problem);
  };
  const program = instance.program ?? kind.program ?? t("the program");
  // A Cursor instance with its own CURSOR_API_KEY runs on that key, with no browser sign-in (as T3 Code).
  const cursorAccount =
    instance.kind === "cursor" && !instance.env.some((v) => v.name === "CURSOR_API_KEY");
  const [cursorWaiting, setCursorWaiting] = useState(false);
  useEffect(() => {
    if (!cursorWaiting) return;
    const timer = setInterval(() => {
      void loadProviders(hostId, true);
    }, 2000);
    const giveUp = setTimeout(() => setCursorWaiting(false), 5 * 60 * 1000);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
      void window.parallax.request(hostId, "cursor/signInCancel", {
        instance: instance.id,
      });
    };
  }, [cursorWaiting, hostId, instance.id]);
  if (cursorWaiting && info.signedIn === true) setCursorWaiting(false);
  // plxd reports a login that failed in the browser or was rejected, as T3 Code's "failed" phase.
  useEffect(() => {
    if (cursorWaiting && info.signInError) {
      setCursorWaiting(false);
      notify({
        key: `provider/${hostId}/${instance.id}`,
        tone: "error",
        title: t("Couldn't sign in to {{name}}", { name: instance.name }),
        body: info.signInError,
      });
    }
  }, [cursorWaiting, info.signInError, hostId, instance.id, instance.name]);
  const signInCursor = async () => {
    retry();
    const answer = await window.parallax.request(hostId, "cursor/signIn", {
      instance: instance.id,
    });
    if ("error" in answer) {
      failed(
        t("Couldn't sign in to {{name}}", { name: instance.name }),
        describeError(answer.error),
      );
      return;
    }
    window.open(answer.result.url, "_blank");
    setCursorWaiting(true);
  };
  // Signed out first, so its waiting ends on the new sign-in rather than on the one it replaces.
  const reauthenticateCursor = async () => {
    retry();
    const answer = await window.parallax.request(hostId, "cursor/signOut", {
      instance: instance.id,
    });
    if ("error" in answer)
      return failed(
        t("Couldn't sign out of {{name}}", { name: instance.name }),
        describeError(answer.error),
      );
    await loadProviders(hostId, true);
    await signInCursor();
  };
  const signOutCursor = async () => {
    retry();
    const answer = await window.parallax.request(hostId, "cursor/signOut", {
      instance: instance.id,
    });
    if ("error" in answer)
      failed(
        t("Couldn't sign out of {{name}}", { name: instance.name }),
        describeError(answer.error),
      );
    else void loadProviders(hostId, true);
  };

  let account = instanceStatus(info);
  // Show the sign-in identity even when the account has a custom display label.
  if (info.signedIn === true && info.account?.includes("@"))
    account = t("Authenticated as {{account}}", { account: info.account });
  // Such as "Pi isn't installed on this host": for Pi, the `pi` its adapter runs, not npx.
  if (!info.installed && info.note) account = capitalized(info.note);

  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={hidden}
      className="mx-auto max-w-3xl min-w-0 px-8 pt-8 pb-16"
    >
      <div className="mb-8 flex items-start gap-3.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/40 bg-(--pane-card)">
          <KindLogo className="size-5" />
        </span>
        <div data-setting="display-name" className="min-w-0 flex-1">
          <SavedField
            aria-label={t("Display name")}
            required
            maxLength={64}
            value={instance.name}
            onSave={(name) => void save({ name: name.trim() })}
            className="-mx-1.5 -my-0.5 w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-heading font-semibold hover:border-border focus:border-border"
          />
          <p className="mt-0.5 truncate text-meta text-muted-foreground">
            {[kind.name !== instance.name && kind.name, info.version].filter(Boolean).join(" · ")}
          </p>
          <ProviderLabels hostId={hostId} instance={instance.id} />
        </div>
        <label
          className="flex shrink-0 items-center gap-2 pt-1 text-body text-muted-foreground"
          title={lastOn ? t("One provider stays on, for new threads.") : undefined}
        >
          {instance.enabled ? t("On") : t("Off")}
          <Switch
            label={t("Use {{name}}", { name: instance.name })}
            checked={instance.enabled}
            disabled={lastOn}
            onChange={(next) => void save({ enabled: next })}
          />
        </label>
        <IconButton label={t("Remove {{name}}", { name: instance.name })} onClick={onRemove}>
          <Trash2 aria-hidden />
        </IconButton>
      </div>
      {removal}
      {!instance.enabled && (
        <p className="mb-6 rounded-xl border border-border bg-surface px-4 py-3 text-body text-muted-foreground">
          {t("Off on this host: new threads and model menus leave out {{name}}'s models.", {
            name: instance.name,
          })}
        </p>
      )}
      <Card label={t("Account")}>
        {canInstall ? (
          <Row
            title={t("Install")}
            description={
              <span className="flex items-center gap-1.5">
                <StatusDot tone="error" />
                <span className="min-w-0">
                  {busy ? t("Installing {{name}}…", { name: kind.name }) : account}
                </span>
              </span>
            }
          >
            {!signingIn && (
              // Hovering says what it runs.
              <span className="group relative">
                <button
                  type="button"
                  aria-label={t("Install {{name}}", { name: kind.name })}
                  aria-describedby={npmLine ? `${id}-install` : undefined}
                  disabled={busy}
                  onClick={() => void install()}
                  className={primaryButton}
                >
                  {busy ? t("Installing…") : t("Install")}
                </button>
                {npmLine && (
                  <span
                    id={`${id}-install`}
                    role="tooltip"
                    className="pointer-events-none invisible absolute top-full right-0 z-10 mt-2 w-max max-w-96 rounded-md border border-border bg-surface px-2.5 py-1.5 text-meta text-foreground shadow-composer group-hover:visible"
                  >
                    <Trans values={{ command: npmLine }}>
                      Runs <code className="font-mono">{"{{command}}"}</code>
                    </Trans>
                  </span>
                )}
              </span>
            )}
          </Row>
        ) : (
          <Row
            title={t("Status")}
            description={
              <span className="flex min-h-5 items-center gap-1.5">
                <StatusDot
                  tone={info.signedIn === true ? "on" : instanceTone(info) ? "error" : "off"}
                />
                <span className="min-w-0">{account}</span>
                <InstancePlan info={info} />
              </span>
            }
          >
            {cursorAccount && info.installed && info.signedIn === true && !cursorWaiting && (
              <button type="button" onClick={() => void signOutCursor()} className={outlineButton}>
                {t("Sign out")}
              </button>
            )}
            {((cursorAccount && info.installed && !cursorWaiting) ||
              (info.login && info.installed && !signingIn)) && (
              <button
                type="button"
                aria-label={
                  info.signedIn === true
                    ? t("Re-authenticate {{name}}", { name: instance.name })
                    : t("Sign in to {{name}}", { name: instance.name })
                }
                onClick={() => {
                  if (cursorAccount)
                    return void (info.signedIn === true ? reauthenticateCursor() : signInCursor());
                  setInstalling(false);
                  onSignIn(true);
                }}
                className={info.signedIn === true ? outlineButton : primaryButton}
              >
                {info.signedIn === true
                  ? t("Re-authenticate")
                  : instance.kind === "pi"
                    ? t("Login")
                    : t("Sign in")}
              </button>
            )}
          </Row>
        )}
        {cursorWaiting && (
          <Row
            title={t("Sign-in")}
            description={t("Approve the sign-in in your browser. This keeps waiting until you do.")}
          >
            <button type="button" onClick={() => setCursorWaiting(false)} className={quietButton}>
              {t("Cancel")}
            </button>
          </Row>
        )}
        {signingIn && (
          <Suspense>
            <SignInTerminal
              target={
                installing ? { hostId, install: instance.kind } : { hostId, provider: instance.id }
              }
              name={installing ? kind.name : instance.name}
              onExit={onSignedIn}
              onClose={() => onSignIn(false)}
            />
          </Suspense>
        )}
      </Card>
      <Section title={t("Runtime")}>
        {instance.kind === "cursor" ? (
          <Row
            title="Cursor SDK"
            description={
              info.note ??
              t("Runs through the Cursor SDK on this host. Needs Node.js 22.13 or newer.")
            }
          />
        ) : ollamaCloud ? (
          <Row
            title="Ollama Cloud"
            description={t(
              "Runs Ollama Cloud's models on this host with the key in OLLAMA_API_KEY.",
            )}
          />
        ) : (
          <>
            {choices && version && (
              <Row
                title={t("Version")}
                description={t("Which {{name}} this instance runs.", { name: kind.name })}
              >
                <Segmented
                  label={t("Version")}
                  options={choices.map((v) => ({
                    value: v.label,
                    name: v.label,
                  }))}
                  value={version.label}
                  onChange={(label) =>
                    void save(
                      withVersion(
                        instance,
                        choices.find((v) => v.label === label)!,
                      ),
                    )
                  }
                />
              </Row>
            )}
            <Row
              title={t("Binary path")}
              description={
                info.path
                  ? t("Path to the {{name}} binary this instance runs. Found at {{path}}.", {
                      name: kind.name,
                      path: info.path,
                    })
                  : t("Path to the {{name}} binary this instance runs. Not found on the host.", {
                      name: kind.name,
                    })
              }
            >
              <SavedField
                aria-label={t("Binary path")}
                placeholder={
                  kind.program ?? (instance.kind === "ollamaCloud" ? "claude" : undefined)
                }
                required={instance.kind === "acp"}
                value={instance.program ?? ""}
                onSave={(next) => void save({ program: next.trim() || undefined })}
              />
            </Row>
            {homeVar && (
              <Row
                title={t("{{variable}} path", { variable: homeVar })}
                description={t("Custom {{name}} home and config directory, for a second account.", {
                  name: kind.name,
                })}
              >
                <SavedField
                  aria-label={t("{{variable}} path", { variable: homeVar })}
                  placeholder={t("Default")}
                  value={instance.home ?? ""}
                  onSave={(home) => void save({ home: home.trim() || undefined })}
                />
              </Row>
            )}
            <Row
              title={kind.wholeArgs ? t("Arguments") : t("Launch arguments")}
              description={
                kind.wholeArgs
                  ? t("Every argument passed to {{program}}, separated by spaces.", { program })
                  : t(
                      "Additional arguments passed to {{program}} on session start, separated by spaces.",
                      { program },
                    )
              }
            >
              <SavedField
                aria-label={kind.wholeArgs ? t("Arguments") : t("Launch arguments")}
                value={instance.args.join(" ")}
                onSave={(args) => void save({ args: argsOf(args) })}
              />
            </Row>
            {/* plxd notes the SDK installing, or the Node.js it needs (0061). */}
            {instance.kind === "claude" && (
              <Row
                title="Claude Agent SDK"
                description={
                  info.note ??
                  t(
                    "Runs Claude Code through the Agent SDK on this host. Needs Node.js 22.16 or newer.",
                  )
                }
              />
            )}
          </>
        )}
      </Section>
      <EnvSection env={instance.env} onSave={(env) => save({ env })} />
      <ProviderModels hostId={hostId} info={info} onSave={(models) => save({ models })} />
      {usage && (instance.kind === "claude" || instance.kind === "codex") && (
        <UsageSection usage={usage.get(instance.id)} period={period} onPeriod={onPeriod} />
      )}
      {keyProvider && keys && (
        <KeysSection
          hostId={hostId}
          provider={keyProvider}
          keys={keys}
          onKeys={onKeys}
          usage={usage}
          period={period}
        />
      )}
    </div>
  );
}

/**
 * An instance's variables: a Variables row with Add variable, then each by name, with its value to
 * edit (a secret's never shows, and a new one replaces it), and Remove. A new one is a secret by
 * default when its name has KEY, TOKEN, or SECRET in it.
 */
function EnvSection({
  env,
  onSave,
}: {
  env: ProviderEnvVar[];
  onSave: (env: ProviderEnvVar[]) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  // Unset until the box is clicked: then the name decides.
  const [secretPick, setSecret] = useState<boolean>();
  const secret = secretPick ?? /KEY|TOKEN|SECRET/i.test(name);
  const reset = () => {
    setAdding(false);
    setName("");
    setSecret(undefined);
  };

  return (
    <Section title={t("Environment")}>
      <Row
        title={t("Variables")}
        description={t("API keys, base URLs, and other settings this instance's runs get.")}
      >
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={`${quietButton} flex items-center gap-1 border border-border [&_svg]:size-3.5`}
        >
          <Plus aria-hidden />
          {t("Add variable")}
        </button>
      </Row>
      {env.map((v, i) => (
        <div key={v.name} className={settingRow}>
          <div className="min-w-0">
            <span className="block truncate font-mono text-body">{v.name}</span>
            {v.secret && (
              <span className="block text-body text-muted-foreground">
                {t("Secret, kept in the host's keychain")}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <SavedField
              aria-label={t("Value of {{name}}", { name: v.name })}
              type={v.secret ? "password" : "text"}
              placeholder={v.secret ? "••••" : ""}
              value={v.secret ? "" : (v.value ?? "")}
              onSave={(value) => {
                // An emptied secret keeps the stored one.
                if (!v.secret || value)
                  void onSave(env.map((each, j) => (j === i ? { ...each, value } : each)));
              }}
            />
            <IconButton
              label={t("Remove {{name}}", { name: v.name })}
              onClick={() => void onSave(env.filter((_, j) => j !== i))}
            >
              <X aria-hidden />
            </IconButton>
          </div>
        </div>
      ))}
      {adding && (
        <form
          aria-label={t("Add variable")}
          onSubmit={(e) => {
            e.preventDefault();
            const value = (e.currentTarget.elements.namedItem("value") as HTMLInputElement).value;
            void onSave([...env.filter((v) => v.name !== name), { name, value, secret }]);
            reset();
          }}
          className="flex flex-col gap-3 border-border px-4 py-3.5 not-last:border-b"
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="text-body text-muted-foreground">
              {t("Name")}
              <input
                name="name"
                required
                pattern="[A-Za-z_][A-Za-z0-9_]*"
                title={t("Letters, digits, and _, not starting with a digit.")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                className={`${field} font-mono`}
              />
            </label>
            <label className="text-body text-muted-foreground">
              {t("Value")}
              <input
                name="value"
                type={secret ? "password" : "text"}
                spellCheck={false}
                autoComplete="off"
                className={field}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-body text-muted-foreground">
            <Switch label={t("Secret")} checked={secret} onChange={setSecret} />
            {t("Secret: kept in the host's keychain, and never shown again")}
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={reset} className={quietButton}>
              {t("Cancel")}
            </button>
            <button type="submit" className={primaryButton}>
              {t("Add variable")}
            </button>
          </div>
        </form>
      )}
    </Section>
  );
}

/** A stored API key, shown only masked, with its `usage` lines. Remove asks first, in place. */
function KeyRow({
  hostId,
  account,
  usage,
  onRemoved,
}: {
  hostId: string;
  account: KeyAccount;
  usage?: ReactNode;
  onRemoved: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(true);
    const answer = await window.parallax.request(hostId, "accounts/keys/remove", {
      id: account.id,
    });
    setRemoving(false);
    // Already gone, such as removed by another client: that's what Remove wanted.
    if ("error" in answer && answer.error.data?.kind !== "accountNotFound")
      notify({
        tone: "error",
        title: t("Couldn't remove {{name}}", { name: account.label }),
        body: accountsError(answer.error),
      });
    else onRemoved();
  };

  return (
    <div className={settingRow}>
      <div className="min-w-0">
        <span className="block truncate text-body font-medium">{account.label}</span>
        <span className="block truncate text-body text-muted-foreground">
          {confirming
            ? t("Remove this key? Parallax deletes it from the host's keychain.")
            : t("{{provider}} API key · {{key}}", {
                provider: providerNames[account.provider] ?? account.provider,
                key: account.maskedKey,
              })}
        </span>
        {usage}
      </div>
      <div className="flex shrink-0 gap-1">
        {confirming ? (
          <ConfirmRemove
            disabled={removing}
            onRemove={() => void remove()}
            onCancel={() => setConfirming(false)}
          />
        ) : (
          <button type="button" className={quietButton} onClick={() => setConfirming(true)}>
            {t("Remove")}
          </button>
        )}
      </div>
    </div>
  );
}

/** A pane's usage over `period`, with the period to show. */
function UsageSection({
  usage,
  period,
  onPeriod,
}: {
  usage?: AccountUsage;
  period: Period;
  onPeriod: (period: Period) => void;
}) {
  return (
    <Section
      title={t("Usage")}
      action={
        <Segmented label={t("Usage period")} options={periods} value={period} onChange={onPeriod} />
      }
    >
      <div className={settingRow}>
        <div className="min-w-0">
          <UsageLines usage={usage} period={period} />
        </div>
      </div>
    </Section>
  );
}

/** The host's API keys for `provider`, each with its usage over `period`, to add and remove. */
function KeysSection({
  hostId,
  provider,
  keys,
  onKeys,
  usage,
  period,
}: {
  hostId: string;
  provider: Provider;
  keys: KeyAccount[];
  onKeys: PaneProps["onKeys"];
  usage?: ReadonlyMap<string, AccountUsage>;
  period: Period;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <Section title={t("{{provider}} API keys", { provider: providerNames[provider] })}>
      {keys
        .filter((k) => k.provider === provider)
        .map((account) => (
          <KeyRow
            key={account.id}
            hostId={hostId}
            account={account}
            usage={usage && <UsageLines usage={usage.get(account.id)} period={period} />}
            onRemoved={() => onKeys((all) => all?.filter((k) => k.id !== account.id))}
          />
        ))}
      {adding ? (
        <KeyForm
          hostId={hostId}
          provider={provider}
          onDone={(account) => {
            setAdding(false);
            if (account) onKeys((all) => [...(all ?? []), account]);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex w-full items-center gap-2 rounded-b-xl px-4 py-3 text-body text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-4"
        >
          <Plus aria-hidden />
          {t("Add API key")}
        </button>
      )}
    </Section>
  );
}

/**
 * Adds an API key for `provider` on a host. The key is read from its field once, then the field is cleared:
 * plxd keeps it in the host's keychain and only ever answers with its masked form. `onDone`
 * gets the new account, or nothing when cancelled.
 */
function KeyForm({
  hostId,
  provider,
  onDone,
}: {
  hostId: string;
  provider: Provider;
  onDone: (account?: KeyAccount) => void;
}) {
  // One id while the form is open, so sending it again can't store the key twice (0007).
  const [id] = useState(uuidv7);
  const [saving, setSaving] = useState(false);
  const save = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    const keyField = form.elements.namedItem("key") as HTMLInputElement;
    const params = {
      id,
      provider,
      label: data.get("label") as string,
      key: keyField.value,
    };
    keyField.value = "";
    setSaving(true);
    const answer = await window.parallax.request(hostId, "accounts/keys/add", params);
    setSaving(false);
    if ("error" in answer)
      notify({
        tone: "error",
        title: t("Couldn't add the API key"),
        body: accountsError(answer.error),
      });
    else onDone(answer.result.account);
  };

  return (
    <form
      aria-label={t("Add API key")}
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
      className="flex flex-col gap-3 border-border px-4 py-3.5 not-last:border-b"
    >
      <label className="text-body text-muted-foreground">
        {t("Label")}
        {/* Within plxd's limits (a label with a non-space, of at most 256 bytes, and a key of at
            least 20), so it never answers invalidParams. */}
        <input
          name="label"
          required
          pattern=".*\S.*"
          title={t("A label can't be only spaces.")}
          maxLength={64}
          placeholder={t("Work")}
          className={field}
        />
      </label>
      <label className="text-body text-muted-foreground">
        {t("API key")}
        <input
          name="key"
          type="password"
          required
          minLength={20}
          autoComplete="off"
          spellCheck={false}
          className={field}
        />
        <span className="mt-1 block text-faint-foreground">
          {t("Kept in the host's keychain. Parallax never shows it again.")}
        </span>
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => onDone()} className={quietButton}>
          {t("Cancel")}
        </button>
        <button type="submit" disabled={saving} className={primaryButton}>
          {t("Add key")}
        </button>
      </div>
    </form>
  );
}
