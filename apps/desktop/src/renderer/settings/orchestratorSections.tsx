import { t } from "i18next";
import { RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { AgentEffort, Orchestrator, RoleModel } from "../../protocol/generated/protocol";
import { useConnectedNow, useShownConnection } from "../ConnectionStatus";
import { EffortMenu } from "../EffortMenu";
import { describeError } from "../errors";
import { IconPicker } from "../IconPicker";
import { iconImageBytes } from "../images";
import { ModelMenu } from "../ModelMenu";
import { useCatalog, type Catalog, type Model, type Provider } from "../models";
import { notify } from "../notifications";
import { autonomyLevels } from "../OrchestratorPermission";
import {
  behaviorPrefs,
  newThreadPrefs,
  quietOrchestrators,
  setAlert,
  type OrchestratorAlert,
} from "../prefs";
import type { RepoRef } from "../../protocol/generated/protocol";
import { ProjectIcon } from "../Sidebar";
import type { ThreadsView } from "../threads";
import { IconButton, Picker } from "../ui";
import { Button } from "../ui/controls";
import {
  dangerButton,
  field,
  outlineButton,
  quietButton,
  Row,
  rowField,
  Section,
  Switch,
} from "./parts";
import { defaultBackend } from "./shared";

// One orchestrator's settings, which its own dialog (0112) and Settings > Orchestrators both show.
// Each saves as it changes, and shows only on a plxd that takes it.

type Change = Parameters<ThreadsView["updateOrchestrator"]>[1];

/** What every section takes. */
export interface OrchestratorSection {
  hostId: string;
  orchestrator: Orchestrator;
  save: Saves["save"];
}

export interface Saves {
  /** Saves `change`, saying so if it fails. */
  save: (change: Change) => Promise<boolean>;
  /**
   * Runs `work`, which resolves to why it failed, or undefined. A failed one named by `text` is
   * text the user would lose, until another by that name succeeds.
   */
  run: (work: () => Promise<string | undefined>, text?: string) => Promise<boolean>;
  /** Whether anything is on its way, or once it's in, "saved". */
  status?: "saving" | "saved";
  /** Waits for all that's on its way, and resolves to whether no text was left unsaved. */
  settled: () => Promise<boolean>;
}

/** Saves for `orchestrator`, one after another as they're asked. */
export function useSaves(orchestrator: Orchestrator, view: ThreadsView): Saves {
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useState(false);
  const running = useRef(new Set<Promise<boolean>>());
  const lost = useRef(new Set<string>());
  const run: Saves["run"] = async (work, text) => {
    const going = work().then(
      (failed) => {
        if (failed)
          notify({
            key: `orchestrator-settings/${orchestrator.id}`,
            tone: "error",
            title: t("Couldn't save {{name}}", { name: orchestrator.name }),
            body: failed,
          });
        if (text && failed) lost.current.add(text);
        else if (text) lost.current.delete(text);
        return !failed;
      },
      () => false,
    );
    running.current.add(going);
    setPending((n) => n + 1);
    const ok = await going;
    running.current.delete(going);
    setPending((n) => n - 1);
    setSaved(ok);
    return ok;
  };
  return {
    run,
    save: (change) =>
      run(
        () => view.updateOrchestrator(orchestrator.id, change),
        Object.keys(change).find((key) => ["name", "checks"].includes(key)),
      ),
    status: pending > 0 ? "saving" : saved ? "saved" : undefined,
    settled: async () => {
      await Promise.all(running.current);
      return lost.current.size === 0;
    },
  };
}

const useCapabilities = (hostId: string) => {
  const connection = useShownConnection(hostId);
  return connection?.status === "connected" ? connection.capabilities : {};
};

/** Its name and icon, and what every thread it starts is told. */
export function GeneralSection({
  hostId,
  orchestrator,
  save,
  run,
}: OrchestratorSection & { run: Saves["run"] }) {
  const connection = useShownConnection(hostId);
  const capabilities = useCapabilities(hostId);
  const pickerId = useId();
  const [name, setName] = useState(orchestrator.name);
  const iconable = "orchestratorEdit" in capabilities;
  return (
    <Section title={t("General")}>
      <Row title={iconable ? t("Name and icon") : t("Name")}>
        <div className="flex h-8 w-64 items-center gap-1 rounded-md border border-border bg-background pr-2.5 pl-0.5 has-[input:focus-visible]:border-ring">
          {iconable ? (
            <>
              <IconButton label={t("Choose icon")} aria-haspopup="dialog" popoverTarget={pickerId}>
                <ProjectIcon icon={orchestrator.icon} className="size-4" />
              </IconButton>
              <IconPicker
                id={pickerId}
                value={orchestrator.icon}
                onPick={(icon) => void save({ icon })}
                maxImageBytes={iconImageBytes(connection)}
              />
            </>
          ) : (
            <span className="grid size-7 place-items-center">
              <ProjectIcon icon={orchestrator.icon} className="size-4" />
            </span>
          )}
          <input
            aria-label={t("Name")}
            value={name}
            maxLength={128}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              const next = name.trim();
              if (next && next !== orchestrator.name) void save({ name: next });
              else setName(orchestrator.name);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="min-w-0 flex-1 bg-transparent text-body focus-visible:outline-none"
          />
        </div>
      </Row>
      {"orchestratorInstructions" in capabilities && (
        <Instructions hostId={hostId} orchestrator={orchestrator.id} run={run} />
      )}
    </Section>
  );
}

/** The most plxd keeps, in UTF-8 bytes (daemon/src/context/memory.rs). */
const maxInstructions = 32 * 1024;

/** What the user has every thread of the orchestrator told, in `instructions.md` (0112). */
function Instructions({
  hostId,
  orchestrator,
  run,
}: {
  hostId: string;
  orchestrator: string;
  run: Saves["run"];
}) {
  const connectedNow = useConnectedNow(hostId);
  // What the host has, once it's read, and what's typed over it.
  const [kept, setKept] = useState<string>();
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const id = useId();
  useEffect(() => {
    if (!connectedNow) return;
    let stopped = false;
    void window.parallax
      .request(hostId, "memory/read", {
        scope: { kind: "orchestrator", id: orchestrator },
        path: "instructions.md",
      })
      .then((answer) => {
        if (stopped) return;
        if ("result" in answer) setKept(answer.result.content);
        else if (answer.error.data?.kind === "contextNotFound") setKept("");
        else return setError(describeError(answer.error));
        setError(undefined);
      });
    return () => {
      stopped = true;
    };
  }, [hostId, orchestrator, connectedNow]);

  const shown = text ?? kept ?? "";
  const size = new TextEncoder().encode(shown).length;
  const over = size > maxInstructions;
  const commit = () => {
    if (text === undefined || text === kept) return;
    void run(async () => {
      if (over) return t("The instructions are too long. Shorten them to save them.");
      const at = {
        scope: { kind: "orchestrator", id: orchestrator } as const,
        path: "instructions.md",
      };
      const answer = text.trim()
        ? await window.parallax.request(hostId, "memory/write", { ...at, content: text })
        : kept
          ? await window.parallax.request(hostId, "memory/delete", at)
          : undefined;
      if (answer && "error" in answer) return describeError(answer.error);
      setKept(text.trim() ? text : "");
      // Anything typed since stays.
      setText((now) => (now === text ? undefined : now));
      return undefined;
    }, "instructions");
  };
  const count = new Intl.NumberFormat();
  return (
    <div data-setting="thread-instructions" className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="text-body font-medium">
          {t("Thread instructions")}
        </label>
        <span
          className={`text-meta tabular-nums ${over ? "text-danger" : "text-faint-foreground"}`}
        >
          {count.format(size)} / {count.format(maxInstructions)}
        </span>
      </div>
      <p id={`${id}-about`} className="mt-0.5 text-meta text-muted-foreground">
        {t("Every new thread here reads these, and so does the orchestrator.")}
      </p>
      <textarea
        id={id}
        aria-describedby={`${id}-about`}
        aria-invalid={over || undefined}
        rows={4}
        disabled={kept === undefined}
        placeholder={t("Use pnpm. Run the tests before opening a pull request.")}
        value={shown}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        className={`${field} mt-2! field-sizing-content max-h-72 min-h-22 resize-none disabled:opacity-60 aria-invalid:border-danger`}
      />
      {error && (
        <p role="alert" className="mt-1.5 text-meta text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The composer's own menus are borderless; on a settings row they get a field's outline. */
const pickerBox = "rounded-lg border border-border bg-background";

/** What the orchestrator runs on, and what its new threads do, on any of its host's accounts. */
export function ModelsSection({
  hostId,
  orchestrator,
  save,
  state,
}: OrchestratorSection & { state: ThreadsView["state"] }) {
  const capabilities = useCapabilities(hostId);
  const catalog = useCatalog(hostId);
  const prefs = newThreadPrefs.use();
  const connectedNow = useConnectedNow(hostId);
  const [defaults, setDefaults] = useState<{ orchestrator?: string; worker?: string }>({});
  useEffect(() => {
    if (!connectedNow) return;
    let stopped = false;
    void Promise.all([
      defaultBackend(hostId, "orchestrator"),
      defaultBackend(hostId, "worker"),
    ]).then(([main, worker]) => !stopped && setDefaults({ orchestrator: main, worker }));
    return () => {
      stopped = true;
    };
  }, [hostId, connectedNow]);
  if (!("orchestratorModels" in capabilities)) return null;

  const off: Partial<Record<Provider, string>> = {};
  const cannot: Partial<Record<Provider, string>> = {};
  for (const { id, name, enabled, orchestrator: can } of catalog.instances) {
    if (!enabled) off[id] = t("{{name}} is turned off in Settings > Providers.", { name });
    if (off[id]) cannot[id] = off[id];
    else if (!can) cannot[id] = t("{{name}} can't run an orchestrator yet.", { name });
  }
  const run = orchestrator.run ? state.runs[orchestrator.run] : undefined;
  // What it's on now: its run's, or before its first message, what the composer starts it on.
  const starting =
    prefs.model?.provider === defaults.orchestrator
      ? prefs.model?.id
      : catalog.models.find((m) => m.provider === defaults.orchestrator)?.id;
  const now: RoleModel | undefined = run
    ? { backend: run.backend, model: run.model, effort: run.effort ?? "high" }
    : defaults.orchestrator
      ? { backend: defaults.orchestrator, model: starting, effort: prefs.effort }
      : undefined;
  return (
    <Section title={t("Models")}>
      <ModelRow
        title={t("Orchestrator")}
        description={
          !run
            ? t("What it starts on.")
            : orchestrator.runModel
              ? t("It moves to this on its next message.")
              : t("What it runs on. A change starts with its next message.")
        }
        reset={run ? t("Keep the current model") : t("Use the default model")}
        catalog={catalog}
        unavailable={cannot}
        value={orchestrator.runModel}
        fallback={now}
        onChange={(runModel) => save({ runModel })}
      />
      <ModelRow
        title={t("Threads")}
        description={t("What a new thread starts on, unless you or the orchestrator pick another.")}
        reset={t("Use the default model")}
        catalog={catalog}
        unavailable={off}
        value={orchestrator.childModel}
        fallback={defaults.worker ? { backend: defaults.worker } : undefined}
        onChange={(childModel) => save({ childModel })}
      />
    </Section>
  );
}

/** A role's model and effort. `value` is the user's pick, and `fallback` what goes without one. */
function ModelRow({
  title,
  description,
  reset,
  catalog,
  unavailable,
  value,
  fallback,
  onChange,
}: {
  title: string;
  description: string;
  /** Names the button that drops the pick. */
  reset: string;
  catalog: Catalog;
  unavailable: Partial<Record<Provider, string>>;
  value?: RoleModel;
  fallback?: RoleModel;
  onChange: (value: RoleModel) => Promise<boolean>;
}) {
  const shown = value ?? fallback;
  const instance = (id: string | undefined) => catalog.instances.find((i) => i.id === id);
  // The slider passes each level on its way: the last is saved once it rests.
  const [effort, setEffort] = useState<AgentEffort>();
  const rest = useRef<{ timer: number; commit: () => void }>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(rest.current?.timer);
      rest.current?.commit();
    },
    [],
  );
  if (!shown || !catalog.models.length)
    return (
      <Row title={title} description={description}>
        <span className="text-body text-muted-foreground">{t("No models")}</span>
      </Row>
    );
  const model: Model = catalog.known.find(
    (m) => m.provider === shown.backend && m.id === shown.model,
  ) ?? {
    id: shown.model ?? "",
    name: shown.model || t("Default model"),
    provider: shown.backend,
    contexts: [],
  };
  const level = effort ?? shown.effort;
  const pick = (m: Model) =>
    void onChange({
      backend: m.provider,
      model: m.id,
      ...(instance(m.provider)?.efforts !== false && {
        effort: level ?? newThreadPrefs.get().effort,
      }),
    });
  const turn = (next: AgentEffort) => {
    window.clearTimeout(rest.current?.timer);
    setEffort(next);
    const commit = () => {
      rest.current = undefined;
      void onChange({
        backend: shown.backend,
        ...(shown.model && { model: shown.model }),
        effort: next,
      }).then(() => setEffort((now) => (now === next ? undefined : now)));
    };
    rest.current = { timer: window.setTimeout(commit, 400), commit };
  };
  return (
    <Row title={title} description={description}>
      {value && (
        <IconButton label={reset} onClick={() => void onChange({ backend: "" })}>
          <RotateCcw />
        </IconButton>
      )}
      <span className={pickerBox}>
        <ModelMenu
          catalog={catalog}
          unavailable={unavailable}
          value={model}
          onChange={pick}
          align="end"
        />
      </span>
      {level && instance(shown.backend)?.efforts !== false && (
        <span className={pickerBox}>
          <EffortMenu value={level} onChange={turn} align="end" />
        </span>
      )}
    </Row>
  );
}

const alerts = (): { alert: OrchestratorAlert; title: string; description: string }[] => [
  {
    alert: "needsYou",
    title: t("Needs you"),
    description: t("When it or one of its threads has a question or needs approval."),
  },
  {
    alert: "done",
    title: t("Finished"),
    description: t("When it or one of its threads finishes."),
  },
  {
    alert: "failed",
    title: t("Failed"),
    description: t("When it or one of its threads fails."),
  },
];

/** Which of its notifications reach the user on this computer, over Settings > General's. */
export function NotificationsSection({
  hostId,
  orchestrator,
  onOpenSettings,
}: Pick<OrchestratorSection, "hostId" | "orchestrator"> & {
  /** Opens Settings on the app's own notifications. */
  onOpenSettings?: () => void;
}) {
  const key = `${hostId}/${orchestrator.id}`;
  const quiet = quietOrchestrators.use()[key] ?? [];
  const { systemNotifications, inAppNotifications } = behaviorPrefs.use();
  const none = !systemNotifications && !inAppNotifications;
  return (
    <Section title={t("Notifications")}>
      {none && (
        <Row
          title={t("Notifications are off for every thread")}
          description={t("Turn them on in Settings > General to use these.")}
        >
          {onOpenSettings && (
            <Button size="sm" variant="outline" onClick={onOpenSettings}>
              {t("Open settings")}
            </Button>
          )}
        </Row>
      )}
      {alerts().map(({ alert, title, description }) => (
        <Row key={alert} title={title} description={description}>
          <Switch
            label={title}
            checked={!quiet.includes(alert)}
            onChange={(on) => setAlert(key, alert, on)}
          />
        </Row>
      ))}
    </Section>
  );
}

/** The autonomy levels as a Picker's options. */
export const autonomyOptions = () =>
  autonomyLevels.map((a) => ({
    value: a.value,
    label: t(a.name),
    description: t(a.detail),
  }));

/** The line on who answers at `autonomy`, shown under its Row. */
export const autonomyDetail = (autonomy: string) => {
  const detail = autonomyLevels.find((a) => a.value === autonomy)?.detail;
  return detail && t(detail);
};

/** What it and its threads may do without the user. */
export function AccessSection({ hostId, orchestrator, save }: OrchestratorSection) {
  const capabilities = useCapabilities(hostId);
  // Asking before the one-way move to Bypass (0042), as the sidebar's Full access does.
  const [confirming, setConfirming] = useState(false);
  const permission = "orchestratorPermission" in capabilities;
  const autonomy = "orchestratorAutonomy" in capabilities;
  if (!permission && !autonomy) return null;
  return (
    <Section title={t("Access")}>
      {permission && (
        <Row
          title={t("Permissions")}
          description={
            orchestrator.permission === "bypass"
              ? t("Full access: it and its threads run without asking. This can't be turned back.")
              : confirming
                ? t("It and its threads will run without asking. This can't be turned back.")
                : t("Auto: it and its threads ask before risky commands.")
          }
        >
          {orchestrator.permission === "bypass" ? (
            <span className="text-body text-muted-foreground">{t("Full access")}</span>
          ) : confirming ? (
            <>
              <button
                type="button"
                className={dangerButton}
                onClick={() => void save({ permission: "bypass" })}
              >
                {t("Give full access")}
              </button>
              <button
                type="button"
                autoFocus
                className={quietButton}
                onClick={() => setConfirming(false)}
              >
                {t("Cancel")}
              </button>
            </>
          ) : (
            <button type="button" className={outlineButton} onClick={() => setConfirming(true)}>
              {t("Give full access")}
            </button>
          )}
        </Row>
      )}
      {autonomy && (
        <Row title={t("Autonomy")} description={autonomyDetail(orchestrator.autonomy ?? "routine")}>
          <Picker
            field
            label={t("Autonomy")}
            value={orchestrator.autonomy ?? "routine"}
            onChange={(value) => void save({ autonomy: value as Orchestrator["autonomy"] })}
            options={autonomyOptions()}
            align="end"
            className="w-44"
            panelClassName="w-[24rem]"
          />
        </Row>
      )}
    </Section>
  );
}

/** How many of its threads run at once, and on whose bill. */
export function LimitsSection({ hostId, orchestrator, save }: OrchestratorSection) {
  if (!("orchestratorPlacement" in useCapabilities(hostId))) return null;
  return (
    <Section title={t("Limits")}>
      <Row
        title={t("Threads at once")}
        description={t("How many run together. Over it, a new thread waits in its queue.")}
      >
        <input
          key={orchestrator.maxChildren}
          type="number"
          aria-label={t("Threads at once")}
          min={1}
          max={100}
          defaultValue={orchestrator.maxChildren}
          onBlur={(e) => {
            const next = Math.round(Number(e.target.value));
            if (next >= 1 && next <= 100 && next !== orchestrator.maxChildren)
              void save({ maxChildren: next });
            else e.target.value = String(orchestrator.maxChildren ?? "");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={`${rowField} w-24! text-right tabular-nums`}
        />
      </Row>
      <Row
        title={t("Allow API keys")}
        description={t(
          "Off, a thread never starts on an API key account, nor falls back to one at a usage limit.",
        )}
      >
        <Switch
          label={t("Allow API keys")}
          checked={orchestrator.allowApiKeys ?? false}
          onChange={(allowApiKeys) => void save({ allowApiKeys })}
        />
      </Row>
    </Section>
  );
}

/** Whether `LandingSection` has anything to set for `orchestrator`. */
export const lands = (capabilities: object, orchestrator: Orchestrator) =>
  !!orchestrator.repoPath && ("integrationBranch" in capabilities || "checks" in capabilities);

/** Where its threads' work lands, and what runs after. */
export function LandingSection({
  hostId,
  orchestrator,
  save,
  repoId,
}: OrchestratorSection & {
  /** The repo entry at its repository, whose branches it lists. */
  repoId?: string;
}) {
  const capabilities = useCapabilities(hostId);
  const [refs, setRefs] = useState<RepoRef[]>();
  const [checks, setChecks] = useState(orchestrator.checks ?? "");
  const canRef = "integrationBranch" in capabilities && "repoRefs" in capabilities;
  const connectedNow = useConnectedNow(hostId);
  useEffect(() => {
    if (!canRef || !repoId || !connectedNow) return;
    let stale = false;
    void window.parallax.request(hostId, "repo/refs", { repo: repoId }).then((answer) => {
      if (!stale && "result" in answer) setRefs(answer.result.refs);
    });
    return () => {
      stale = true;
    };
  }, [hostId, canRef, repoId, connectedNow]);
  const base = orchestrator.baseBranch;
  return (
    <>
      {"integrationBranch" in capabilities && !!orchestrator.repoPath && (
        <Section title="Git">
          <Row
            title={t("Base branch")}
            description={t(
              "Its integration branch is cut from this, and its pull request targets it. One already cut stays where it is.",
            )}
          >
            <Picker
              field
              label={t("Base branch")}
              placeholder={t("Default branch")}
              value={base ?? ""}
              onChange={(baseBranch) => void save({ baseBranch })}
              options={[
                ...(base && !refs?.some((r) => r.name === base)
                  ? [{ value: base, label: base }]
                  : []),
                ...(refs ?? []).map((r) => ({ value: r.name, label: r.name })),
              ]}
              search={(refs?.length ?? 0) > 8 ? t("Search branches") : undefined}
              align="end"
              className="w-44"
              panelClassName="w-72"
            />
          </Row>
          {orchestrator.integrationBranch && (
            <Row title={t("Integration branch")} description={t("Where its threads land.")}>
              <code
                title={orchestrator.integrationBranch}
                className="max-w-56 truncate font-mono text-meta text-muted-foreground select-text"
              >
                {orchestrator.integrationBranch}
              </code>
            </Row>
          )}
          {"landing" in capabilities && (
            <Row
              title={t("Land automatically")}
              description={t(
                "Its threads land without waiting for your approval. Those waiting keep waiting.",
              )}
            >
              <Switch
                label={t("Land automatically")}
                checked={orchestrator.autoLand ?? false}
                onChange={(autoLand) => void save({ autoLand })}
              />
            </Row>
          )}
        </Section>
      )}
      {"checks" in capabilities && !!orchestrator.repoPath && (
        <Section title={t("Checks")}>
          <div data-setting="checks" className="px-4 py-3">
            <span className="block text-meta text-muted-foreground">
              {t(
                "Runs in the integration worktree after each landing, for up to 30 minutes. Empty means a clean merge is enough.",
              )}
              {orchestrator.proposedChecks &&
                ` ${t("It proposed: {{checks}}. It never runs until you set it here.", { checks: orchestrator.proposedChecks })}`}
            </span>
            <textarea
              aria-label={t("Checks command")}
              rows={2}
              spellCheck={false}
              maxLength={4096}
              placeholder={orchestrator.proposedChecks ?? "pnpm test"}
              value={checks}
              onChange={(e) => setChecks(e.target.value)}
              onBlur={() => {
                if (checks !== (orchestrator.checks ?? "")) void save({ checks });
              }}
              className={`${field} font-mono`}
            />
          </div>
        </Section>
      )}
    </>
  );
}
