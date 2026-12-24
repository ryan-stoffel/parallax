import { t } from "i18next";
import { RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { AgentEffort, Orchestrator, RoleModel } from "../../protocol/generated/protocol";
import { useConnectedNow, useLastCapabilities, useShownConnection } from "../ConnectionStatus";
import { EffortMenu } from "../EffortMenu";
import { describeError } from "../errors";
import { IconPicker } from "../IconPicker";
import { iconImageBytes } from "../images";
import { ModelMenu } from "../ModelMenu";
import { useCatalog, type Catalog, type Model, type Provider } from "../models";
import { dismiss, notify } from "../notifications";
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
import { useCommit } from "./leaving";
import { defaultBackend } from "./shared";

// One orchestrator's settings, which its own dialog (0112) and Settings > Orchestrators both show.
// Each saves as it changes, and shows only on a plxd that takes it.

type Change = Parameters<ThreadsView["updateOrchestrator"]>[1];

/** What every section takes. */
export interface OrchestratorSection {
  hostId: string;
  orchestrator: Orchestrator;
  saves: Saves;
}

/** A field whose text the user would lose if it didn't save. */
type TextField = "name" | "instructions" | "checks";

export interface Saves {
  /** Saves `change`, saying so if it fails. */
  save: (change: Change) => Promise<boolean>;
  /** Runs `work`, which resolves to why it failed, or undefined. `field` is whose text it saves. */
  run: (work: () => Promise<string | undefined>, field?: TextField) => Promise<boolean>;
  /** Why a field's text isn't saved, until it is or is dropped. */
  failed: Readonly<Partial<Record<TextField, string>>>;
  /** Forgets that a field's text wasn't saved, as when it's put back. */
  drop: (field: TextField) => void;
  /** Whether anything is on its way, or once it's in, "saved". */
  status?: "saving" | "saved";
  /** Waits for all that's on its way, and resolves to whether no text was left unsaved. */
  settled: () => Promise<boolean>;
}

/** Saves for `orchestrator`, one after another as they're asked. */
export function useSaves(orchestrator: Orchestrator, view: ThreadsView): Saves {
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<Saves["failed"]>({});
  const running = useRef(new Set<Promise<boolean>>());
  // As `failed`, which a wait for all of them can't read before it's drawn.
  const lost = useRef(new Set<TextField>());
  const notice = `orchestrator-settings/${orchestrator.id}`;
  const mark = (field: TextField, why?: string) => {
    if (why) lost.current.add(field);
    else lost.current.delete(field);
    if (lost.current.size === 0) dismiss(notice);
    setFailed((all) => ({ ...all, [field]: why }));
  };
  const run: Saves["run"] = async (work, field) => {
    const ended = (why?: string) => {
      if (why)
        notify({
          key: notice,
          tone: "error",
          title: t("Couldn't save {{name}}", { name: orchestrator.name }),
          body: why,
        });
      if (field) mark(field, why);
      return !why;
    };
    const going = work().then(ended, (error: unknown) =>
      ended(error instanceof Error ? error.message : String(error)),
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
        "name" in change ? "name" : "checks" in change ? "checks" : undefined,
      ),
    failed,
    drop: (field) => mark(field),
    status:
      pending > 0 ? "saving" : saved && !Object.values(failed).some(Boolean) ? "saved" : undefined,
    settled: async () => {
      await Promise.all(running.current);
      return lost.current.size === 0;
    },
  };
}

/** Under a field whose text didn't save: why, and to try again or put back what's saved. */
function Unsaved({
  why,
  onRetry,
  onRevert,
}: {
  why: string;
  onRetry: () => void;
  onRevert: () => void;
}) {
  return (
    // A press here doesn't leave the field, which would save it before Revert puts it back.
    <div className="mt-1.5 flex items-start gap-1" onMouseDown={(e) => e.preventDefault()}>
      <p role="alert" className="min-w-0 flex-1 py-1 text-meta wrap-anywhere text-danger">
        {t("Not saved. {{reason}}", { reason: why })}
      </p>
      <Button size="sm" onClick={onRetry}>
        {t("Retry")}
      </Button>
      <Button size="sm" onClick={onRevert}>
        {t("Revert")}
      </Button>
    </div>
  );
}

/** Its name and icon, and what every thread it starts is told. */
export function GeneralSection({ hostId, orchestrator, saves }: OrchestratorSection) {
  const connection = useShownConnection(hostId);
  const capabilities = useLastCapabilities(hostId);
  const pickerId = useId();
  // What's typed over its name, which may change elsewhere meanwhile.
  const [typed, setTyped] = useState<string>();
  const name = typed ?? orchestrator.name;
  const iconable = "orchestratorEdit" in capabilities;
  const revert = () => {
    setTyped(undefined);
    saves.drop("name");
  };
  const renamed = name.trim() !== "" && name.trim() !== orchestrator.name;
  const commit = useCommit(typed, renamed, () => {
    if (!renamed) return revert();
    void saves.save({ name: name.trim() }).then((ok) => {
      // Anything typed since stays.
      if (ok) setTyped((now) => (now === typed ? undefined : now));
    });
  });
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
                onPick={(icon) => void saves.save({ icon })}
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
            data-unsaved={saves.failed.name && "failed"}
            value={name}
            maxLength={128}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="min-w-0 flex-1 bg-transparent text-body focus-visible:outline-none"
          />
        </div>
      </Row>
      {saves.failed.name && (
        <div className="border-b border-border/40 px-4 pb-2">
          <Unsaved why={saves.failed.name} onRetry={commit} onRevert={revert} />
        </div>
      )}
      {"orchestratorInstructions" in capabilities && (
        <Instructions hostId={hostId} orchestrator={orchestrator.id} saves={saves} />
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
  saves,
}: {
  hostId: string;
  orchestrator: string;
  saves: Saves;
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
  const failed = saves.failed.instructions;
  const commit = useCommit(text, text !== undefined && text !== kept, () => {
    if (text === undefined || text === kept) {
      if (failed) saves.drop("instructions");
      return;
    }
    void saves.run(async () => {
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
  });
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
        data-unsaved={failed && "failed"}
        rows={4}
        disabled={kept === undefined}
        placeholder={t("Use pnpm. Run the tests before opening a pull request.")}
        value={shown}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        className={`${field} mt-2! field-sizing-content max-h-72 min-h-22 resize-none disabled:opacity-60 aria-invalid:border-danger`}
      />
      {failed && (
        <Unsaved
          why={failed}
          onRetry={commit}
          onRevert={() => {
            setText(undefined);
            saves.drop("instructions");
          }}
        />
      )}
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
  saves: { save },
  state,
}: OrchestratorSection & { state: ThreadsView["state"] }) {
  const capabilities = useLastCapabilities(hostId);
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
          run
            ? t("The model it runs on. A change applies from its next message.")
            : t("The model it starts on.")
        }
        picked={t("Applies from its next message.")}
        reset={run ? t("Keep the current model") : t("Use the default model")}
        catalog={catalog}
        unavailable={cannot}
        value={orchestrator.runModel}
        fallback={now}
        onChange={(runModel) => save({ runModel })}
      />
      <ModelRow
        title={t("Threads")}
        description={t(
          "The model new threads start on, unless you or the orchestrator pick another.",
        )}
        picked={t("For new threads.")}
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

/**
 * A role's model and effort. `value` is the user's pick, and `fallback` what goes without one. A
 * pick is described by `picked`, after its account when more than one offers that model.
 */
function ModelRow({
  title,
  description,
  picked,
  reset,
  catalog,
  unavailable,
  value,
  fallback,
  onChange,
}: {
  title: string;
  description: string;
  picked: string;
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
  // A level the slider still rests on goes with what replaces it, not over it.
  const replace = (next: RoleModel) => {
    window.clearTimeout(rest.current?.timer);
    rest.current = undefined;
    setEffort(undefined);
    void onChange(next);
  };
  const pick = (m: Model) =>
    replace({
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
  const account = instance(model.provider)?.name ?? model.provider;
  const several = catalog.models.filter((m) => m.id === model.id).length > 1;
  return (
    <Row
      title={title}
      description={value ? (several ? `${account} · ${picked}` : picked) : description}
    >
      {value && (
        <IconButton label={reset} onClick={() => replace({ backend: "" })}>
          <RotateCcw />
        </IconButton>
      )}
      <span className={pickerBox}>
        <ModelMenu
          catalog={catalog}
          unavailable={unavailable}
          value={model}
          onChange={pick}
          label={[title, model.name, account].join(", ")}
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

const alerts = (): { alert: OrchestratorAlert; title: string; description?: string }[] => [
  { alert: "needsYou", title: t("Needs you"), description: t("Questions and approval requests.") },
  { alert: "done", title: t("Finished") },
  { alert: "failed", title: t("Failed") },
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
    <Section
      title={t("Notifications")}
      note={t("For this orchestrator and its threads, on this computer.")}
    >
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
export function AccessSection({ hostId, orchestrator, saves: { save } }: OrchestratorSection) {
  const capabilities = useLastCapabilities(hostId);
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
export function LimitsSection({ hostId, orchestrator, saves: { save } }: OrchestratorSection) {
  if (!("orchestratorPlacement" in useLastCapabilities(hostId))) return null;
  return (
    <Section title={t("Limits")}>
      <Row title={t("Threads at once")} description={t("Additional threads wait in the queue.")}>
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
          "Threads can use API key accounts, including as a fallback at a usage limit. Usage charges may apply.",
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
  saves,
  repoId,
}: OrchestratorSection & {
  /** The repo entry at its repository, whose branches it lists. */
  repoId?: string;
}) {
  const { save } = saves;
  const capabilities = useLastCapabilities(hostId);
  const [refs, setRefs] = useState<RepoRef[]>();
  // What's typed over its checks, which may change elsewhere meanwhile.
  const [typed, setTyped] = useState<string>();
  const checks = typed ?? orchestrator.checks ?? "";
  const changed = checks !== (orchestrator.checks ?? "");
  const revertChecks = () => {
    setTyped(undefined);
    if (saves.failed.checks) saves.drop("checks");
  };
  const commitChecks = useCommit(typed, changed, () => {
    if (!changed) return revertChecks();
    void save({ checks }).then((ok) => {
      if (ok) setTyped((now) => (now === typed ? undefined : now));
    });
  });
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
              onChange={(e) => setTyped(e.target.value)}
              onBlur={commitChecks}
              data-unsaved={saves.failed.checks && "failed"}
              className={`${field} font-mono`}
            />
            {saves.failed.checks && (
              <Unsaved why={saves.failed.checks} onRetry={commitChecks} onRevert={revertChecks} />
            )}
          </div>
        </Section>
      )}
    </>
  );
}
