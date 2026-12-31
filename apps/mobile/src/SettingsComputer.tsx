// A computer's settings, a page per section of the desktop's Settings, in its words: Accounts,
// Threads, Schedules, Source control, Computer use, Scripts, Connections, and Storage
// (SettingsProviders.tsx has Providers, which shows Accounts under it, as the desktop's does).
// Each reads and changes that computer's plxd, and a picker at the top moves the page to another
// computer.
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import * as Clipboard from "expo-clipboard";
import { t } from "i18next";
import { ArrowUpRight, Copy, Download, KeyRound, Plus, RefreshCw, ShieldCheck } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { Linking, Switch, View } from "react-native";

import type {
  AccountsDefaultsGetResult,
  ComputerStatus,
  GithubStatus,
  ImportableSession,
  KeyAccount,
  Provider,
  RemotePairResult,
  RepoScript,
  Role,
  ScheduledTask,
} from "../../desktop/src/protocol/generated/protocol";
import { msg } from "../../desktop/src/i18n";
import { HOSTED_CLIENT_NAME, isHostedSession } from "../../desktop/src/preload/hostedClient";
import { HOSTED_READ_ONLY } from "../../desktop/src/renderer/guestLinks";
import { describeError } from "../../desktop/src/renderer/errors";
import {
  accountOptions,
  accountsError,
  githubLine,
  importAccount,
  nextLabel,
  providerNames,
  scheduleLabel,
  scriptRoles,
  type AccountOption,
} from "../../desktop/src/renderer/settings/shared";
import { isRepository } from "../../desktop/src/renderer/threads";
import { uuidv7 } from "../../desktop/src/renderer/uuidv7";
import { Choices } from "./Choices";
import { showAlert, showPrompt } from "./dialogStore";
import { useComputer, useFleet, type Computer } from "./fleet";
import { BrowserLinkSheet } from "./HostedClient";
import { ago, type SettingsScreens } from "./nav";
import { useRemoteSessions } from "./remoteSessions";
import { NewThreadsSection, PhoneConnections } from "./Settings";
import { choiceKey, pages, type SettingsPage } from "./settingsLogic";
import { ProvidersPage } from "./SettingsProviders";
import { Action, Block, can, ComputerPicker, fail, Field, Note, Page, Section, SwitchRow, useHostSettings } from "./SettingsParts";
import { Button, Dot, GitHubLogo, Row, T, useColors } from "./ui";
import { font } from "./theme";

/** Asks for one line of text, resolving to it, or undefined when cancelled. */
const ask = (title: string, message?: string, secure = false) =>
  new Promise<string | undefined>((done) =>
    showPrompt(
      title,
      message,
      [
        { text: t("Cancel"), style: "cancel", onPress: () => done(undefined) },
        { text: t("OK"), onPress: (text?: string) => done(text ?? "") },
      ],
      secure ? "secure-text" : "plain-text",
    ),
  );

/** Asks before something that can't be undone, then does it. */
const confirm = (title: string, message: string, action: string, run: () => void) =>
  showAlert(title, message, [
    { text: t("Cancel"), style: "cancel" },
    { text: action, style: "destructive", onPress: run },
  ]);

/**
 * Accounts: the host's default account for threads and for an orchestrator, as New
 * thread sets them, and its API keys, kept in its keychain.
 */
function AccountsPage({ m }: { m: Computer }) {
  const c = useColors();
  const id = m.machine.id;
  const [defaults, setDefaults] = useState<AccountsDefaultsGetResult>();
  const [options, setOptions] = useState<AccountOption[]>();
  const [keys, setKeys] = useState<KeyAccount[]>();
  const [error, setError] = useState<string>();
  const [picking, setPicking] = useState<Role>();

  const load = useCallback(async () => {
    const [got, offered, listed] = await Promise.all([
      window.parallax.request(id, "accounts/defaults/get", {}),
      accountOptions(id),
      window.parallax.request(id, "accounts/keys/list", {}),
    ]);
    if ("result" in got) setDefaults(got.result);
    if (typeof offered !== "string") setOptions(offered);
    if ("result" in listed) setKeys(listed.result.accounts);
    setError(
      "error" in got ? accountsError(got.error) : typeof offered === "string" ? offered : "error" in listed ? accountsError(listed.error) : undefined,
    );
  }, [id]);
  // Again once the computer connects, as the desktop reloads a host's settings.
  useEffect(() => {
    if (m.connectedNow) void load();
  }, [load, m.connectedNow]);

  const choose = async (role: Role, key: string) => {
    const option = options?.find((o) => choiceKey(o.account) === key);
    const answer = await window.parallax.request(id, "accounts/defaults/set", {
      role,
      ...(option && { account: option.account }),
    });
    if ("error" in answer) fail(t("Couldn't change the default account"), accountsError(answer.error));
    else setDefaults(answer.result);
  };
  const labelOf = (role: Role) => {
    const chosen = defaults?.[role];
    if (!chosen) return t("None");
    return options?.find((o) => choiceKey(o.account) === choiceKey(chosen))?.label ?? t("Not on this host anymore");
  };
  const addKey = async (provider: Provider) => {
    const label = await ask(t("Add {{provider}} API key", { provider: providerNames[provider] }), t("Label, such as Work"));
    if (!label?.trim()) return;
    const key = await ask(label.trim(), t("API key. Kept in the host's keychain. Parallax never shows it again."), true);
    if (key === undefined) return;
    if (key.length < 20) return fail(t("Couldn't add the API key"), t("An API key is at least 20 characters."));
    const answer = await window.parallax.request(id, "accounts/keys/add", {
      id: uuidv7(),
      provider,
      label: label.trim().slice(0, 64),
      key,
    });
    if ("error" in answer) fail(t("Couldn't add the API key"), accountsError(answer.error));
    else void load();
  };
  const removeKey = (account: KeyAccount) =>
    confirm(t("Remove {{name}}?", { name: account.label }), t("Remove this key? Parallax deletes it from the host's keychain."), t("Remove"), async () => {
      const answer = await window.parallax.request(id, "accounts/keys/remove", { id: account.id });
      // Already gone, such as removed by another client: that's what Remove wanted.
      if ("error" in answer && answer.error.data?.kind !== "accountNotFound")
        fail(t("Couldn't remove {{name}}", { name: account.label }), accountsError(answer.error));
      else void load();
    });
  const roles: [Role, string, string][] = [
    ["worker", t("Threads"), t("New threads run on it unless they pick another.")],
    ["orchestrator", t("Orchestrators"), t("An orchestrator thread runs on it.")],
  ];

  return (
    <>
      {error && (
        <Section>
          <Note alert>{error}</Note>
        </Section>
      )}
      <Section title={t("Default accounts")} footer={t("Accounts are the host's Claude Code sign-in and its Anthropic API keys.")}>
        {roles.map(([role, title, detail], i) => (
          <Row
            key={role}
            title={title}
            detail={detail}
            last={i === roles.length - 1}
            right={<T muted>{defaults ? labelOf(role) : "…"}</T>}
            chevron
            onPress={options ? () => setPicking(role) : undefined}
          />
        ))}
      </Section>
      {(["anthropic", "openai"] as const).map((provider) => (
        <Section key={provider} title={t("{{provider}} API keys", { provider: providerNames[provider] })}>
          {keys
            ?.filter((k) => k.provider === provider)
            .map((account) => (
              <Row
                key={account.id}
                icon={KeyRound}
                title={account.label}
                detail={t("{{provider}} API key · {{key}}", { provider: providerNames[account.provider] ?? account.provider, key: account.maskedKey })}
                onPress={() => removeKey(account)}
              />
            ))}
          <Row icon={Plus} iconColor={c.accent} title={t("Add API key")} last onPress={() => void addKey(provider)} />
        </Section>
      ))}
      <Choices
        title={picking === "orchestrator" ? t("Orchestrators") : t("Threads")}
        open={!!picking}
        value={choiceKey(picking && defaults?.[picking])}
        options={[
          { value: "", label: t("None"), description: t("Each new thread asks.") },
          ...(options ?? []).map((o) => ({ value: choiceKey(o.account), label: o.label })),
        ]}
        onChoose={(key) => picking && void choose(picking, key)}
        onClose={() => setPicking(undefined)}
      />
    </>
  );
}

/**
 * Threads: whether the host's runs wait out a usage limit and resume, and continue after a plxd
 * restart (0049, 0060), and importing past sessions from its desktop apps (PLX-881).
 */
function ThreadsPage({ m }: { m: Computer }) {
  const { settings, error, set } = useHostSettings(m);
  const supported = can(m, "autoResume");
  return (
    <>
      <Section title={t("Resuming threads")}>
        <SwitchRow
          title={t("Resume after a usage limit")}
          detail={
            error ??
            (!supported
              ? t("This host's plxd can't resume threads after a usage limit.")
              : t("A thread a usage limit stopped continues once the limit resets. Each thread's menu can override this. An orchestrator's threads always do."))
          }
          value={settings?.autoResume ?? false}
          disabled={!supported || !settings}
          onChange={(autoResume) => void set({ autoResume }, autoResume ? t("Couldn't turn resuming on") : t("Couldn't turn resuming off"))}
          last={settings?.continueAfterRestart === undefined}
        />
        {settings?.continueAfterRestart !== undefined && (
          <SwitchRow
            title={t("Continue threads after restarts")}
            detail={t("A thread that was working when plxd restarted, as after an update, is told to continue where it left off. Either way, its queued messages wait for Resume.")}
            value={settings.continueAfterRestart}
            onChange={(continueAfterRestart) =>
              void set({ continueAfterRestart }, continueAfterRestart ? t("Couldn't turn continuing on") : t("Couldn't turn continuing off"))
            }
            last
          />
        )}
      </Section>
      <ImportSessions m={m} />
    </>
  );
}

const appNames: Record<string, string> = { claude: "Claude", codex: "Codex", cursor: "Cursor" };

/** The host's past sessions from the Claude, Codex, and Cursor desktop apps, each to import. */
function ImportSessions({ m }: { m: Computer }) {
  const id = m.machine.id;
  const [sessions, setSessions] = useState<ImportableSession[]>();
  const [error, setError] = useState<string>();
  const [looking, setLooking] = useState(false);
  const [busy, setBusy] = useState<string>();
  if (!can(m, "threadImport")) return null;
  const look = async () => {
    setLooking(true);
    const answer = await window.parallax.request(id, "thread/importable", {});
    setLooking(false);
    if ("error" in answer) setError(describeError(answer.error));
    else {
      setSessions(answer.result.sessions);
      setError(undefined);
    }
  };
  const take = async (s: ImportableSession) => {
    setBusy(s.id);
    const providers = await window.parallax.request(id, "providers/list", { refresh: false });
    const account = importAccount(s.source, "result" in providers ? providers.result.providers : undefined);
    const answer = await window.parallax.request(id, "thread/import", { source: s.source, id: s.id, ...(account && { account }) });
    setBusy(undefined);
    if ("error" in answer) fail(t("Couldn't import {{title}}", { title: s.title }), answer.error);
    else void look();
  };
  return (
    <Section title={t("Import", { context: "section" })}>
      <Row
        icon={Download}
        title={looking ? t("Looking for sessions in Claude, Codex, and Cursor…") : t("Import sessions")}
        detail={t("Bring past sessions from the Claude, Codex, and Cursor desktop apps into Archived as threads on this computer.")}
        last={!sessions && !error}
        onPress={looking ? undefined : () => void look()}
      />
      {error && <Note alert>{error}</Note>}
      {sessions?.length === 0 && <Note>{t("No sessions from the Claude, Codex, or Cursor desktop apps on this computer.")}</Note>}
      {sessions?.map((s, i) => (
        <Row
          key={`${s.source}:${s.id}`}
          title={s.title}
          detail={[appNames[s.source] ?? s.source, s.cwd?.split(/[\\/]/).filter(Boolean).pop(), ago(s.updatedAt)].filter(Boolean).join(" · ")}
          last={i === sessions.length - 1}
          right={
            s.thread ? <T muted>{t("Imported")}</T> : <Action label={busy === s.id ? t("Importing…") : t("Import")} disabled={!!busy} onPress={() => void take(s)} />
          }
        />
      ))}
    </Section>
  );
}

/** Schedules: the host's scheduled tasks (0063), each to pause, run now, or delete. */
function SchedulesPage({ m }: { m: Computer }) {
  const id = m.machine.id;
  const [tasks, setTasks] = useState<ScheduledTask[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const supported = can(m, "schedules");
  const load = useCallback(async () => {
    const answer = await window.parallax.request(id, "schedule/list", {});
    if ("error" in answer) setError(describeError(answer.error));
    else {
      setTasks(answer.result.tasks);
      setError(undefined);
    }
  }, [id]);
  useEffect(() => {
    if (supported && m.connectedNow) void load();
  }, [supported, m.connectedNow, load]);

  const act = async (task: ScheduledTask, action: "pause" | "run" | "delete") => {
    setBusy(task.id);
    const answer =
      action === "run"
        ? await window.parallax.request(id, "schedule/run", { id: task.id })
        : action === "delete"
          ? await window.parallax.request(id, "schedule/delete", { id: task.id })
          : await window.parallax.request(id, "schedule/save", {
              id: task.id,
              title: task.title,
              prompt: task.prompt,
              enabled: !task.enabled,
              schedule: task.schedule,
              thread: task.thread,
              orchestrator: task.orchestrator,
              repo: task.repo,
              account: task.account,
              model: task.model,
              effort: task.effort,
              permission: task.permission,
            });
    setBusy(undefined);
    if ("error" in answer) {
      const title = { title: task.title };
      fail(
        action === "run"
          ? t("Couldn't run {{title}}", title)
          : action === "delete"
            ? t("Couldn't delete {{title}}", title)
            : task.enabled
              ? t("Couldn't pause {{title}}", title)
              : t("Couldn't resume {{title}}", title),
        answer.error,
      );
    }
    void load();
  };
  const menu = (task: ScheduledTask) =>
    showAlert(task.title, task.prompt, [
      ...(task.schedule.type !== "webhook" ? [{ text: t("Run now"), onPress: () => void act(task, "run") }] : []),
      { text: t("Delete"), style: "destructive" as const, onPress: () => void act(task, "delete") },
      { text: t("Cancel"), style: "cancel" as const },
    ]);

  const empty = !supported
    ? t("This host's plxd can't schedule tasks.")
    : error && !tasks
      ? error
      : tasks === undefined
        ? t("Loading…")
        : tasks.length === 0
          ? t("No scheduled tasks. Ask an agent to schedule one.")
          : undefined;
  return (
    <Section title={t("Scheduled tasks")} footer={t("Prompts that run on a timer or a webhook, in their thread or a new one.")}>
      {empty ? (
        <Note alert={empty === error}>{empty}</Note>
      ) : (
        tasks!.map((task, i) => {
          const when = !task.enabled
            ? t("Paused")
            : task.schedule.type === "webhook"
              ? t("Listening")
              : task.nextRunAt
                ? t("Next run {{when}}", { when: nextLabel(task.nextRunAt) })
                : t("Not scheduled");
          const last =
            task.lastRunStatus === "never"
              ? ""
              : ` · ${
                  task.lastRunError
                    ? t("Last run {{status}}: {{error}}", { status: task.lastRunStatus, error: task.lastRunError })
                    : t("Last run {{status}}", { status: task.lastRunStatus })
                }`;
          const prompt = task.prompt.length > 120 ? `${task.prompt.slice(0, 120)}…` : task.prompt;
          return (
            <Row
              key={task.id}
              title={task.title}
              detail={[prompt, `${scheduleLabel(task.schedule)} · ${when}${last}`, task.webhook?.url ?? task.webhook?.path]
                .filter(Boolean)
                .join("\n")}
              last={i === tasks!.length - 1}
              onPress={busy === task.id ? undefined : () => menu(task)}
              right={
                <Switch
                  accessibilityLabel={t("Enable {{title}}", { title: task.title })}
                  value={task.enabled}
                  disabled={busy === task.id}
                  onValueChange={() => void act(task, "pause")}
                />
              }
            />
          );
        })
      )}
      {error && tasks && <Note alert>{error}</Note>}
    </Section>
  );
}

/**
 * Source control: GitHub through the `gh` CLI plxd runs on the host. On a plxd with
 * `githubSetup` (PLX-423), it installs `gh` and signs it in with a one-time code.
 */
function SourceControlPage({ m }: { m: Computer }) {
  const c = useColors();
  const id = m.machine.id;
  const supported = can(m, "githubStatus");
  const setup = can(m, "githubSetup");
  const [status, setStatus] = useState<GithubStatus>();
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const load = useCallback(async () => {
    const answer = await window.parallax.request(id, "github/status", {});
    if ("error" in answer) setError(describeError(answer.error));
    else {
      setStatus(answer.result);
      setError(undefined);
    }
  }, [id]);
  useEffect(() => {
    if (supported && m.connectedNow) void load();
  }, [supported, m.connectedNow, load]);
  // The row moves on by itself once the install ends or the browser approves the code.
  const waiting = !!status?.installing || !!status?.signingIn;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const install = async () => {
    const answer = await window.parallax.request(id, "github/install", {});
    if ("error" in answer) fail(t("Couldn't install the GitHub CLI"), answer.error);
    else setStatus(answer.result);
  };
  const signIn = async () => {
    setStarting(true);
    const answer = await window.parallax.request(id, "github/signIn", {});
    setStarting(false);
    if ("error" in answer) return fail(t("Couldn't sign in to GitHub"), answer.error);
    setStatus((s) => s && { ...s, signingIn: answer.result, setupNote: undefined });
    void Linking.openURL(answer.result.url);
  };
  const cancel = async () => {
    const answer = await window.parallax.request(id, "github/signInCancel", {});
    if ("error" in answer) fail(t("Couldn't cancel the GitHub sign-in"), answer.error);
    await load();
  };

  const line = !supported
    ? { detail: t("Update plxd on this host to see GitHub here."), tone: "warn" as const }
    : error
      ? { detail: error, tone: "warn" as const }
      : !status
        ? { detail: t("Checking…"), tone: "warn" as const }
        : githubLine(status, setup);
  const tones = { on: c.added, off: c.faintForeground, warn: c.warning };
  const pending = setup ? status?.signingIn : undefined;
  const note = setup ? status?.setupNote : undefined;
  const action =
    !status || error || !setup
      ? undefined
      : status.installing
        ? undefined
        : !status.installed
          ? { label: t("Install"), run: install }
          : status.signingIn
            ? { label: t("Cancel"), run: cancel }
            : status.signedIn === false
              ? { label: starting ? t("Starting…") : t("Sign in"), run: signIn }
              : undefined;

  return (
    <Section title={t("Hosting")} footer={t("Parallax opens and follows pull requests with the GitHub CLI on each host.")}>
      <Block>
        <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
          <View style={{ paddingTop: 2 }}>
            <GitHubLogo size={20} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <T medium>
              GitHub
              {status?.version && (
                <T faint style={{ fontSize: 13 }}>
                  {`  gh ${status.version}${status.managed ? ` · ${t("installed by Parallax")}` : ""}`}
                </T>
              )}
            </T>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Dot color={tones[line.tone]} />
              <T muted alert={!!error} style={{ fontSize: 13, lineHeight: 18, flex: 1 }}>
                {line.detail}
              </T>
            </View>
            {note && (
              <T alert style={{ fontSize: 13, lineHeight: 18, color: c.warning }}>
                {note}
              </T>
            )}
          </View>
          {action && <Action label={action.label} disabled={starting} onPress={() => void action.run()} />}
          {!setup && status && !status.installed && (
            <Action label={t("Install")} onPress={() => void Linking.openURL("https://cli.github.com")} />
          )}
        </View>
      </Block>
      {pending && (
        <>
          <Block>
            <T muted style={{ fontSize: 13, lineHeight: 18 }}>
              {t("Enter this code at {{url}}. It expires at {{time}}.", {
                url: pending.url.replace(/^https:\/\//, ""),
                time: new Date(pending.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
              })}
            </T>
            <T
              accessibilityLabel={t("One-time code")}
              selectable
              style={{ fontFamily: font.monoBold, fontSize: 24, lineHeight: 32, letterSpacing: 3, marginTop: 4 }}
            >
              {pending.code}
            </T>
          </Block>
          <Row icon={Copy} title={t("Copy")} onPress={() => void Clipboard.setStringAsync(pending.code)} />
          <Row icon={ArrowUpRight} title={t("Open GitHub")} onPress={() => void Linking.openURL(pending.url)} />
        </>
      )}
      <Row icon={RefreshCw} title={t("Refresh")} last onPress={supported ? () => void load() : undefined} />
    </Section>
  );
}

/**
 * Computer use (PLX-897): whether plxd on a Mac has Accessibility and Screen Recording, Grant
 * access, which asks macOS there, and the apps every thread may use without asking.
 */
function ComputerUsePage({ m }: { m: Computer }) {
  const c = useColors();
  const id = m.machine.id;
  const supported = can(m, "computerUse");
  const [status, setStatus] = useState<ComputerStatus>();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const load = useCallback(
    async (request = false) => {
      const answer = await window.parallax.request(id, "computer/status", { request });
      if ("error" in answer) setError(describeError(answer.error));
      else {
        setStatus(answer.result);
        setError(undefined);
      }
    },
    [id],
  );
  useEffect(() => {
    if (supported && m.connectedNow) void load();
  }, [supported, m.connectedNow, load]);
  // Turned on in System Settings, a permission shows here without a refresh.
  const missing = !!status && !(status.accessibility && status.screenRecording);
  useEffect(() => {
    if (!missing) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [missing, load]);

  if (!supported)
    return (
      <Section>
        <Note>{t("Computer use needs plxd on macOS. Update Parallax, or use a Mac, to turn it on.")}</Note>
      </Section>
    );
  const permission = (title: string, detail: string, granted?: boolean, last = false) => (
    <Row
      title={title}
      detail={detail}
      last={last}
      right={
        granted === undefined ? (
          <T muted>{t("Checking…")}</T>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Dot color={granted ? c.added : c.faintForeground} />
            <T muted>{granted ? t("On") : t("Off")}</T>
          </View>
        )
      }
    />
  );
  const forget = (app: string) =>
    confirm(t("Remove {{name}}?", { name: app }), t("A thread asks again before it next uses it."), t("Remove"), async () => {
      const answer = await window.parallax.request(id, "computer/forget", { app });
      if ("error" in answer) fail(t("Couldn't remove {{name}}", { name: app }), answer.error);
      else setStatus(answer.result);
    });

  return (
    <>
      <Section
        title={t("Permissions")}
        footer={
          missing && status
            ? t("macOS lists Parallax's background service as {{program}} under Privacy & Security. Turn it on there for each permission.", { program: status.program })
            : t("Agents can see and operate the apps on this Mac: read a window, click, type, scroll, and press keys, while your pointer and keyboard stay yours. A thread asks before it first uses each app.")
        }
      >
        {permission(t("Accessibility"), t("Reads app windows, and clicks, types, and scrolls in them."), status?.accessibility)}
        {permission(t("Screen Recording"), t("Takes a screenshot of the window an agent works in."), status?.screenRecording, !missing && !error)}
        {error && <Note alert last={!missing}>{error}</Note>}
        {missing && (
          <Row
            icon={ShieldCheck}
            iconColor={c.accent}
            title={asking ? t("Asking macOS…") : t("Grant access")}
            last
            onPress={
              asking
                ? undefined
                : async () => {
                    setAsking(true);
                    await load(true);
                    setAsking(false);
                  }
            }
          />
        )}
      </Section>
      <Section
        title={t("Always allowed")}
        footer={t("Computer use never controls terminals, script runners, Parallax itself, or Keychain Access, and agents are told not to type passwords, pay, or send messages unless you ask.")}
      >
        {!status ? (
          <Note>{t("Checking…")}</Note>
        ) : status.apps.length === 0 ? (
          <Note>{t("No apps yet. When a thread asks to use an app, choose Always allow to add it here.")}</Note>
        ) : (
          status.apps.map((app, i) => (
            <Row key={app} title={app} last={i === status.apps.length - 1} right={<Action label={t("Remove")} onPress={() => forget(app)} />} />
          ))
        )}
      </Section>
    </>
  );
}

const blank: RepoScript = { id: "", name: "", command: "", runOnWorktreeCreate: true };

/**
 * Scripts (PLX-650): a repository's setup and settle scripts, which plxd runs in a thread's
 * worktree, and its parallax.json's, which run only once imported. Edits wait for Save.
 */
function ScriptsPage({ m }: { m: Computer }) {
  const c = useColors();
  const id = m.machine.id;
  const supported = can(m, "setupScripts");
  const repos = m.view.state.repos.filter(isRepository);
  const [repoId, setRepoId] = useState<string>();
  const repo = repos.find((r) => r.id === repoId) ?? repos[0];
  const [picking, setPicking] = useState(false);
  const [saved, setSaved] = useState<RepoScript[]>();
  const [scripts, setScripts] = useState<RepoScript[]>([]);
  const [file, setFile] = useState<{ scripts: RepoScript[]; error?: string }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const repoKey = repo?.id;
  const edited = useRef(false);
  useEffect(() => {
    setSaved(undefined);
    setFile(undefined);
    setError(undefined);
  }, [id, supported, repoKey]);
  useEffect(() => {
    if (!supported || !repoKey || !m.connectedNow) return;
    let live = true;
    void window.parallax.request(id, "repo/scripts", { repo: repoKey }).then((answer) => {
      if (!live) return;
      if ("error" in answer) return setError(describeError(answer.error));
      setSaved(answer.result.scripts);
      // Edits waiting for Save stay, as a reconnect reads these again.
      if (!edited.current) setScripts(answer.result.scripts);
      setFile({ scripts: answer.result.fileScripts ?? [], error: answer.result.fileError });
    });
    return () => {
      live = false;
    };
  }, [id, supported, repoKey, m.connectedNow]);

  if (!supported)
    return (
      <Section>
        <Note>{t("This host's plxd can't run setup scripts.")}</Note>
      </Section>
    );
  if (!repo)
    return (
      <Section>
        <Note>{t("No repositories on this host yet.")}</Note>
      </Section>
    );
  const save = async () => {
    setBusy(true);
    const answer = await window.parallax.request(id, "repo/saveScripts", { repo: repo.id, scripts });
    setBusy(false);
    if ("error" in answer) return fail(t("Couldn't save {{repo}}'s scripts", { repo: repo.name }), answer.error);
    setSaved(answer.result.scripts);
    setScripts(answer.result.scripts);
  };
  const edit = (i: number, change: Partial<RepoScript>) => setScripts(scripts.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const dirty = JSON.stringify(scripts) !== JSON.stringify(saved);
  edited.current = saved !== undefined && dirty;

  return (
    <>
      <Section footer={t("Commands that run in a thread's own worktree: a setup script once the worktree is created, and a settle script when the thread settles. Each runs in a terminal under the thread.")}>
        <Row
          title={t("Repository")}
          right={<T muted>{repo.name}</T>}
          chevron={repos.length > 1}
          last
          onPress={repos.length > 1 ? () => setPicking(true) : undefined}
        />
      </Section>
      {saved === undefined ? (
        <Section title={t("Scripts")}>
          <Note alert={!!error}>{error ?? t("Loading…")}</Note>
        </Section>
      ) : (
        <>
          {scripts.length === 0 && (
            <Section title={t("Scripts")}>
              <Note>{t("No scripts. Add one, or import one from parallax.json.")}</Note>
            </Section>
          )}
          {scripts.map((script, i) => (
            <Section key={i} title={i === 0 ? t("Scripts") : undefined}>
              <Field title={t("Name")} value={script.name} onSave={(name) => edit(i, { name })} />
              <Field title={t("Command")} placeholder="pnpm install" mono multiline value={script.command} onSave={(command) => edit(i, { command })} />
              <SwitchRow title={t("On a new worktree")} value={script.runOnWorktreeCreate ?? false} onChange={(on) => edit(i, { runOnWorktreeCreate: on })} />
              {script.runOnWorktreeCreate && (
                <SwitchRow title={t("Agent waits for it")} value={script.async === false} onChange={(on) => edit(i, { async: on ? false : undefined })} />
              )}
              <SwitchRow title={t("When a thread settles")} value={script.runOnSettle ?? false} onChange={(on) => edit(i, { runOnSettle: on })} />
              <Row title={t("Remove")} destructive last onPress={() => setScripts(scripts.filter((_, j) => j !== i))} />
            </Section>
          ))}
          <Section>
            <Row icon={Plus} iconColor={c.accent} title={t("Add script")} last onPress={() => setScripts([...scripts, blank])} />
          </Section>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button label={t("Discard")} disabled={!dirty || busy} onPress={() => setScripts(saved)} style={{ flex: 1 }} />
            <Button label={t("Save")} primary disabled={!dirty || busy} onPress={() => void save()} style={{ flex: 1 }} />
          </View>
          {(file?.error || (file?.scripts.length ?? 0) > 0) && (
            <Section title={t("From parallax.json")} footer={t("The repository's parallax.json declares these. They run only once you import and save them.")}>
              {file?.error && <Note alert last={!file.scripts.length}>{file.error}</Note>}
              {file?.scripts.map((script, i) => (
                <Row
                  key={script.id}
                  title={scriptRoles(script) ? `${script.name} · ${scriptRoles(script)}` : script.name}
                  detail={script.command}
                  last={i === file.scripts.length - 1}
                  right={<Action label={t("Import")} onPress={() => setScripts([...scripts, script])} />}
                />
              ))}
            </Section>
          )}
        </>
      )}
      <Choices
        title={t("Repository")}
        open={picking}
        value={repo.id}
        options={repos.map((r) => ({ value: r.id, label: r.name }))}
        onChoose={setRepoId}
        onClose={() => setPicking(false)}
      />
    </>
  );
}

/** What a paired computer can do, said before anyone pairs one. */
const GRANTS = msg(
  "A paired computer has full control of this one: it can run agents and commands with full access, open terminals, change settings, and pair other computers. Pair only your own computers.",
);

/** A SHA-256 fingerprint in hex as browsers show it: `AB CD …`. */
const fingerprint = (hex: string) => hex.toUpperCase().match(/../g)!.join(" ");

const iconNames = { laptop: msg("Laptop"), desktop: msg("PC"), mini: msg("Mini PC"), server: msg("Server") };

/**
 * Connections: the host's name and icon for Parallax Connect (0056), Parallax on the web, its
 * `hostedClient` switch with Browser link's link and QR code (0108), and pairing on its network
 * (PLX-641): its switch, Open in a browser, Pair a device's one-time code, and the computers
 * paired with it, each to make read-only (PLX-1364) or revoke.
 */
function ConnectionsPage({ m }: { m: Computer }) {
  const id = m.machine.id;
  const { settings, error, set } = useHostSettings(m);
  const { revoke: revokeSession, makeReadOnly: makeSessionReadOnly, browserLink } = useFleet();
  const [code, setCode] = useState<RemotePairResult & { before: number }>();
  // The link Browser link is showing.
  const [link, setLink] = useState<string>();
  const hosted = settings?.hostedClient;
  const openLink = async () => {
    const answer = await browserLink(id);
    if ("error" in answer) showAlert(t("Browser link"), answer.error);
    else setLink(answer.link);
  };
  const [picking, setPicking] = useState(false);
  const connect = can(m, "connect");
  const remote = can(m, "remote");
  const canMakeReadOnly = can(m, "readOnlyDevices");
  const { status, setStatus, readSessions } = useRemoteSessions(id, remote, m.connectedNow);
  const sessions = status?.sessions ?? [];
  // While a code is up, a computer that pairs shows up here, and the code goes, as it does once
  // plxd ends the pairing: used, locked, or expired.
  const showing = code && sessions.length <= code.before && status?.pairing !== false ? code : undefined;
  const on = settings?.remote;
  const polling = !!showing || (on && !status?.listening);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void readSessions(), 2000);
    return () => clearInterval(timer);
  }, [polling, readSessions]);

  const toggle = (next: boolean) => {
    const run = async () => {
      await set({ remote: next }, next ? t("Couldn't turn pairing on") : t("Couldn't turn pairing off"));
      setCode(undefined);
      void readSessions();
    };
    // This phone may reach it this way: turning it off would end this connection.
    if (!next && m.machine.paired)
      return confirm(
        t("Turn off pairing?"),
        t("This phone reaches {{computer}} on this network, so it disconnects until pairing is on again.", { computer: m.machine.name }),
        t("Turn off"),
        () => void run(),
      );
    void run();
  };
  const pair = async () => {
    const answer = await window.parallax.request(id, "remote/pair", {});
    if ("error" in answer) return fail(t("Couldn't make a pairing code"), answer.error);
    setCode({ ...answer.result, before: sessions.length });
    void readSessions();
  };
  const revoke = (s: { id: string; name: string }) =>
    confirm(t("Revoke {{name}}?", { name: s.name || t("Unnamed computer") }), t("This ends its access to this computer. If it signed in with your account, its key stops working on all your computers for good, and they ask you before letting in another new device."), t("Revoke"), async () => {
      const answer = await revokeSession(id, s.id);
      if ("error" in answer) fail(t("Couldn't revoke the computer"), answer.error);
      else setStatus(answer);
    });
  const makeReadOnly = (s: { id: string; name: string }) =>
    confirm(
      t("Make {{name}} read-only?", { name: s.name || t("Unnamed computer") }),
      `${t("On all your computers, it can read threads but not change anything.")} ${t("This can't be undone. To give it full access, revoke it, then pair it again, or choose Start over with a new key in that device's Settings. From then on, your computers ask you before letting in a new device.")}`,
      t("Make read-only"),
      async () => {
        const answer = await makeSessionReadOnly(id, s.id);
        if ("error" in answer) fail(t("Couldn't make the computer read-only"), answer.error);
        else setStatus(answer);
      },
    );

  if (!connect && !remote && hosted === undefined)
    return (
      <Section>
        <Note>{t("Update plxd on this computer to change its connections here.")}</Note>
      </Section>
    );
  return (
    <>
      {error && (
        <Section>
          <Note alert>{error}</Note>
        </Section>
      )}
      {connect && settings && (
        <Section title="Parallax Connect">
          <Field
            title={t("Device name")}
            placeholder={m.machine.name}
            value={settings.deviceName ?? ""}
            onSave={(deviceName) => void set({ deviceName: deviceName.trim() }, t("Couldn't rename {{computer}}", { computer: m.machine.name }))}
          />
          <Row
            title={t("Icon")}
            right={<T muted>{t(iconNames[settings.deviceIcon as keyof typeof iconNames] ?? "Detected")}</T>}
            chevron
            last
            onPress={() => setPicking(true)}
          />
        </Section>
      )}
      {hosted !== undefined && (
        <Section>
          <SwitchRow
            title={t("Parallax on the web")}
            detail={t(
              "Use this computer at {{site}} in a web browser, and share a thread with a guest. Whoever publishes that site could read every thread a browser opens.",
              { site: HOSTED_CLIENT_NAME },
            )}
            value={hosted}
            onChange={(hostedClient) =>
              void set({ hostedClient }, hostedClient ? t("Couldn't turn Parallax on the web on") : t("Couldn't turn Parallax on the web off"))
            }
            last={!hosted}
          />
          {hosted && (
            <Row
              title={t("Browser link")}
              detail={t(
                "Shows a link and a QR code that open this computer in a browser. They hold no secret: you allow the browser here before it gets in.",
              )}
              chevron
              last
              onPress={() => void openLink()}
            />
          )}
        </Section>
      )}
      {remote && on !== undefined && (
        <Section title={t("Same network")}>
          <SwitchRow title={t("Pair computers on this network")} detail={t(GRANTS)} value={on} onChange={toggle} last={!on && !sessions.length} />
          {on && status?.problem && <Note alert last={false}>{status.problem}</Note>}
          {on && settings?.remoteWeb !== undefined && (
            <SwitchRow
              title={t("Open in a browser")}
              detail={`${t(
                "Serves Parallax at {{addresses}} for a browser, which pairs with a code from Pair a device. On this network the browser warns about this computer's certificate. Continue only if the SHA-256 fingerprint it shows is the one below.",
                {
                  addresses: (showing?.addresses ?? [t("this computer's address")])
                    .map((a) => `https://${a.includes(":") ? a : `${a}:7341`}`)
                    .join(", "),
                },
              )}${status?.fingerprint ? `\n${fingerprint(status.fingerprint)}` : ""}`}
              value={settings.remoteWeb}
              onChange={(remoteWeb) =>
                void set({ remoteWeb }, remoteWeb ? t("Couldn't turn Open in a browser on") : t("Couldn't turn Open in a browser off"))
              }
            />
          )}
          {on && status?.listening && (
            <Row
              title={showing ? t("New code") : t("Pair a device")}
              detail={
                showing
                  ? t("On the other computer, choose Add computer, pick {{name}}, and enter this code. It works once, for 5 minutes. Share it only with your own computer.", { name: showing.name })
                  : t("Shows a short one-time code for another computer to pair with.")
              }
              right={
                showing ? (
                  <T selectable style={{ fontFamily: font.monoBold, fontSize: 17, letterSpacing: 2 }}>
                    {showing.code}
                  </T>
                ) : undefined
              }
              last={!sessions.length}
              onPress={() => void pair()}
            />
          )}
          {sessions.map((s, i) => (
            <Row
              key={s.id}
              title={s.name || t("Unnamed computer")}
              detail={`${isHostedSession(s) ? `${t("Web browser")} · ` : ""}${
                s.readOnly && isHostedSession(s)
                  ? t(HOSTED_READ_ONLY, { paired: t("Paired {{date}}", { date: new Date(s.createdAt).toLocaleDateString() }) })
                  : s.readOnly
                  ? t(
                      "Paired {{date}}. Read-only. To give it full access, revoke it, then pair it again, or choose Start over with a new key in Settings > Connections on that device.",
                      { date: new Date(s.createdAt).toLocaleDateString() },
                    )
                  : t("Paired {{date}}", { date: new Date(s.createdAt).toLocaleDateString() })
              }`}
              last={i === sessions.length - 1}
              right={
                <View style={{ flexDirection: "row", gap: 16 }}>
                  {canMakeReadOnly && !s.readOnly && (
                    <Action label={t("Read-only")} onPress={() => makeReadOnly(s)} />
                  )}
                  <Action label={t("Revoke")} onPress={() => revoke(s)} />
                </View>
              }
            />
          ))}
        </Section>
      )}
      <Choices
        title={t("Icon")}
        open={picking}
        value={settings?.deviceIcon ?? ""}
        options={[
          { value: "", label: t("Detected"), description: t("From the computer's name.") },
          ...Object.entries(iconNames).map(([value, label]) => ({ value, label: t(label) })),
        ]}
        onChoose={(deviceIcon) => void set({ deviceIcon }, t("Couldn't change {{computer}}", { computer: m.machine.name }))}
        onClose={() => setPicking(false)}
      />
      <BrowserLinkSheet link={link} onClose={() => setLink(undefined)} />
    </>
  );
}

/**
 * Storage: whether the host removes a merged thread's worktree (PLX-555), and its archived
 * threads, which Delete all removes with their worktrees.
 */
function StoragePage({ m }: { m: Computer }) {
  const id = m.machine.id;
  const { settings, error, set } = useHostSettings(m);
  const supported = can(m, "worktreeCleanup");
  // An orchestrator's thread goes only with its orchestrator (0093).
  const archived = m.view.state.threads.filter((t) => t.archived && !t.orchestrator);
  const [deleting, setDeleting] = useState(false);
  const count = archived.length;
  const deleteAll = () =>
    confirm(
      t("Delete all archived threads?"),
      t("Delete them? Their transcripts, worktrees, and branches go too. This can't be undone."),
      t("Delete all"),
      async () => {
        setDeleting(true);
        for (const thread of archived) {
          const answer = await window.parallax.request(id, "thread/delete", { runId: thread.id });
          if ("error" in answer) {
            fail(t("Couldn't delete the archived threads"), answer.error);
            break;
          }
        }
        setDeleting(false);
      },
    );
  return (
    <>
      <Section title={t("Worktrees")}>
        <SwitchRow
          title={t("Clean up merged worktrees")}
          detail={
            error ??
            (!supported
              ? t("This host's plxd can't clean up worktrees.")
              : t("When a settled or archived thread's pull request merges, Parallax deletes its worktree and branch. The thread stays."))
          }
          value={settings?.cleanWorktrees ?? false}
          disabled={!supported || !settings}
          onChange={(cleanWorktrees) =>
            void set({ cleanWorktrees }, cleanWorktrees ? t("Couldn't turn worktree cleanup on") : t("Couldn't turn worktree cleanup off"))
          }
          last
        />
      </Section>
      <Section title={t("Archived threads")} footer={t("Deleting removes each one's transcript and worktree from the host.")}>
        <Row
          title={m.view.loading ? t("Counting…") : t("{{count}} archived threads", { count, defaultValue_one: "{{count}} archived thread" })}
          last
          right={<Action label={deleting ? t("Deleting…") : t("Delete all")} disabled={!count || deleting} onPress={deleteAll} />}
        />
      </Section>
    </>
  );
}

const bodies: Record<SettingsPage, ComponentType<{ m: Computer }>> = {
  // Its accounts and API keys too, as the desktop's Providers has them.
  providers: ({ m }) => (
    <>
      <ProvidersPage m={m} />
      <AccountsPage m={m} />
    </>
  ),
  accounts: AccountsPage,
  threads: ThreadsPage,
  schedules: SchedulesPage,
  sourceControl: SourceControlPage,
  computerUse: ComputerUsePage,
  scripts: ScriptsPage,
  connections: ConnectionsPage,
  storage: StoragePage,
};

/**
 * One of a computer's settings pages, with the computer it applies to at the top, under this
 * phone's own settings of that section: Threads' computer for new threads, and Connections'
 * computers.
 */
export function ComputerSettingsScreen({ route, navigation }: NativeStackScreenProps<SettingsScreens, "ComputerSettings">) {
  const { id, page } = route.params;
  const m = useComputer(id);
  useEffect(() => navigation.setOptions({ title: t(pages[page]) }), [page]);
  const Body = bodies[page];
  // No computer yet: the phone's own settings on this page, and the way to add one.
  if (!m)
    return (
      <Page>
        {page === "threads" && <NewThreadsSection />}
        {page === "connections" ? (
          <PhoneConnections />
        ) : (
          <Section footer={t("These settings belong to a computer. Add one to change them here.")}>
            <Row icon={Plus} title={t("Add computer")} last onPress={() => navigation.navigate("AddComputer")} />
          </Section>
        )}
      </Page>
    );
  return (
    <Page>
      {page === "threads" && <NewThreadsSection />}
      {page === "connections" && <PhoneConnections />}
      <ComputerPicker m={m} onChange={(next) => navigation.setParams({ id: next })} />
      {m.shownConnected ? (
        <Body key={id} m={m} />
      ) : (
        <Section>
          <Row icon={RefreshCw} title={t("Reconnect")} last onPress={() => void window.parallax.retry(id)} />
        </Section>
      )}
    </Page>
  );
}
