import { useMemo } from "react";

import type {
  AgentPermission,
  ModelRef,
  ProviderInfo,
  ThreadStartParams,
} from "../protocol/generated/protocol";
import { instanceModels, models, type Model, type Provider } from "./catalog";
import {
  accountLabel,
  discoveredAt,
  kindOf,
  listedProviders,
  useLegacyProviders,
  useProviders,
} from "./providers";
import { merged, stored } from "./stored";

/**
 * What a new thread's run asks of its CLI, sent only to a plxd that advertises `runOptions`, and
 * its context window and fast mode only to one that advertises `contextAndFast`. An open run's
 * message adds the account it moves to, for another provider's model (`sendAccount`).
 */
export type RunOptions = Pick<
  ThreadStartParams,
  "model" | "effort" | "permission" | "contextWindow" | "fast" | "account"
>;

const disabled = stored<string[]>("parallax.disabledProviders", [], (raw, fallback) =>
  Array.isArray(raw) ? raw.filter((c): c is string => typeof c === "string") : fallback,
);

/**
 * The CLIs turned off in Settings > Providers, by `CliKind`, kept current: on an older plxd only.
 * A plxd with `providers` keeps each instance's `enabled` itself.
 */
export const useDisabledClis = disabled.use;

/** Turns a CLI's provider on or off for new threads and model menus on this computer. */
export const setCliEnabled = (cli: string, on: boolean) =>
  disabled.set(
    on ? disabled.get().filter((c) => c !== cli) : [...new Set([...disabled.get(), cli])],
  );

/**
 * A provider instance a thread can run on (`AccountChoice`'s `backend` is its id): what kind it
 * is, the permissions it maps, whether it takes an effort, and whether it can run an orchestrator's
 * orchestrator. `enabled` is off while it's turned off in Settings > Providers.
 */
export interface Instance {
  id: string;
  name: string;
  /** Sign-in identity or plan reported by the provider. */
  account?: string;
  /** Subscription plan reported by the provider, such as `pro`. */
  plan?: string;
  kind: string;
  /** Hub identity, shared by its Claude/Codex runtimes. */
  hub?: string;
  hubName?: string;
  enabled: boolean;
  permissions: AgentPermission[];
  efforts: boolean;
  orchestrator: boolean;
}

/** A host's instances, and the models it offers on them, in the order the model picker lists them. */
export interface Catalog {
  hostId: string;
  instances: Instance[];
  /** The models it offers. */
  models: Model[];
  /** Every model its instances have, offered or not, to name the one an open thread runs on. */
  known: Model[];
}

/**
 * The built-in backends of a plxd without `providers`, whose names the model menu has always shown.
 * Every one maps efforts but Cursor, whose model ids carry the effort (PLX-97, PLX-38, 0036).
 * ponytail: mirrors plxd's `Backend::permissions`, `Backend::efforts`, and
 * `Capabilities::orchestrator`; a plxd with `providers` reports them (`ProviderInfo`).
 */
const builtIns: Omit<Instance, "enabled">[] = [
  {
    id: "claude",
    name: "Claude",
    kind: "claude",
    permissions: ["manual", "edit", "auto", "plan", "bypass"],
    efforts: true,
    orchestrator: true,
  },
  // A Codex thread's modes (0035); Codex's plan mode is experimental, so it has no Plan.
  {
    id: "codex",
    name: "Codex",
    kind: "codex",
    permissions: ["manual", "edit", "auto", "bypass"],
    efforts: true,
    orchestrator: false,
  },
  {
    id: "cursor",
    name: "Cursor",
    kind: "cursor",
    permissions: ["edit", "plan", "auto", "bypass"],
    efforts: false,
    orchestrator: false,
  },
];

/** What this device keeps about an instance's models, by model id. */
interface ModelPrefs {
  /** The order they're listed in. One not in it follows, in its own order. */
  order?: string[];
  /** Those left out of the model picker. */
  hidden?: string[];
  favorites?: string[];
}

const prefs = stored<Record<string, ModelPrefs>>("parallax.modelPrefs", {}, merged);

/** Every instance's `ModelPrefs`, by `prefsKey`, kept current. */
export const useModelPrefs = prefs.use;

/** Where an instance's `ModelPrefs` are kept: per host, since each host has its own instances. */
export const prefsKey = (hostId: string, instance: string) => `${hostId}/${instance}`;

export function updateModelPrefs(key: string, change: (p: ModelPrefs) => ModelPrefs) {
  const all = prefs.get();
  prefs.set({ ...all, [key]: change(all[key] ?? {}) });
}

/** `list` with `id` added, or taken out if it's there. */
export const toggled = (list: string[] = [], id: string) =>
  list.includes(id) ? list.filter((each) => each !== id) : [...list, id];

/** Stars or unstars a model on a host's instance, for this device. */
export const toggleFavorite = (hostId: string, instance: string, id: string) =>
  updateModelPrefs(prefsKey(hostId, instance), (p) => ({
    ...p,
    favorites: toggled(p.favorites, id),
  }));

/** `list` in `p`'s order. */
export function arranged(list: Model[], p: ModelPrefs | undefined): Model[] {
  const order = p?.order ?? [];
  const rank = (m: Model) => {
    const i = order.indexOf(m.id);
    return i < 0 ? order.length + list.indexOf(m) : i;
  };
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/**
 * Whether threads can run on an instance: installed, not signed out, and not refused for its plan,
 * as Cursor refuses a free account. A sign-in plxd can't tell (`null`) counts, so a probe that
 * timed out doesn't hide a provider.
 */
export const canRun = (info: ProviderInfo) =>
  info.installed && info.signedIn !== false && !info.note?.startsWith("[plan_required]");

/**
 * The model picker's catalog: each instance's models in this device's order, without those it
 * hides. Only instances turned on in Settings > Providers that can run offer models, unless none
 * can, when the composer still needs a model and its thread's error says what's wrong. `listed` is
 * plxd's `providers/list`; without it (an older plxd), the built-in backends, turned off by `off`.
 */
export function catalogOf(
  hostId: string,
  listed: ProviderInfo[] | undefined,
  all: Record<string, ModelPrefs>,
  off: string[],
): Catalog {
  const entries = listed
    ? listed.map((info) => ({
        instance: {
          id: info.instance.id,
          name: accountLabel(info),
          ...(info.account && { account: info.account }),
          ...(info.plan && { plan: info.plan }),
          kind: info.instance.kind,
          ...(info.hub && {
            hub: info.hub,
            hubName: info.instance.name,
          }),
          enabled: info.instance.enabled,
          permissions: info.permissions,
          efforts: info.efforts,
          orchestrator: info.orchestrator,
        },
        runs: canRun(info),
        models: instanceModels(info).map((m) => ({
          ...m,
          released: m.released ?? discoveredAt(hostId, info.instance.id, m.id),
        })),
      }))
    : builtIns.map((b) => ({
        instance: { ...b, enabled: !off.includes(b.id) },
        runs: true,
        models: models.filter((m) => m.provider === b.id),
      }));
  const offered = ({ instance, models }: (typeof entries)[number]) => {
    const p = all[prefsKey(hostId, instance.id)];
    return arranged(models, p).filter((m) => !p?.hidden?.includes(m.id));
  };
  const anyRuns = entries.some((e) => e.instance.enabled && e.runs && offered(e).length > 0);
  return {
    hostId,
    instances: entries.map((e) => e.instance),
    known: entries.flatMap((e) => e.models),
    models: entries.flatMap((e) => (!e.instance.enabled || (anyRuns && !e.runs) ? [] : offered(e))),
  };
}

const emptyProviders: ProviderInfo[] = [];

/** `hostId`'s catalog, kept current. Without a host, the built-in one, as on an older plxd. */
export function useCatalog(hostId: string | undefined): Catalog {
  const listed = useProviders(hostId)?.providers;
  const legacy = useLegacyProviders(hostId);
  const available = listed ?? (legacy ? undefined : emptyProviders);
  const all = prefs.use();
  const off = disabled.use();
  return useMemo(
    () => catalogOf(hostId ?? "local", available, all, off),
    [hostId, available, all, off],
  );
}

/** `name` as `@` matches it: lower case, with a dash read as a space, so `gpt 6` finds "GPT-6". */
const plain = (name: string) => name.toLowerCase().replace(/[-_\s]+/g, " ");

const instanceIn = (catalog: Catalog, id: Provider) => catalog.instances.find((i) => i.id === id);

/** Whether `query`, which may hold spaces, is how a word of `m`'s name on, or its account's, goes. */
function goesOn(catalog: Catalog, m: Model, query: string): boolean {
  const account = instanceIn(catalog, m.provider)?.name ?? "";
  return [m.name, `${account} ${m.name}`].some((name) => ` ${plain(name)}`.includes(` ${query}`));
}

/**
 * Whether `query`, which has a space in it, is still typing a model's name, as in `@gpt 6.3 a`. A
 * space ends any other `@`.
 */
export const typingModel = (catalog: Catalog, query: string): boolean =>
  catalog.models.some((m) => !!m.id && goesOn(catalog, m, plain(query)));

/** The most models the `@` menu shows, with nothing typed and with a query. */
const maxModels = { newest: 4, found: 8 };

/**
 * The models of `catalog` that `@` lists for `query` (0110), in the model picker's order: those
 * whose name starts with it, then has a word starting with it, then those whose name and account
 * have a word for each of its words. With nothing typed, each provider's first, then its next. An
 * agent's own default has no id to name it by.
 */
export function modelsFor(catalog: Catalog, query: string): Model[] {
  const listed = catalog.models.filter((m) => !!m.id);
  const q = plain(query).trim();
  if (!q) {
    const place = (m: Model) => listed.filter((o) => o.provider === m.provider).indexOf(m);
    return [...listed].sort((a, b) => place(a) - place(b)).slice(0, maxModels.newest);
  }
  const rank = (m: Model) => {
    if (plain(m.name).startsWith(q)) return 0;
    if (goesOn(catalog, m, q)) return 1;
    const run = instanceIn(catalog, m.provider);
    const words = plain(`${m.name} ${run?.name} ${run && kindOf(run.kind).name}`).split(" ");
    return q.split(" ").every((part) => words.some((word) => word.startsWith(part))) ? 2 : 3;
  };
  return listed
    .map((m) => ({ m, rank: rank(m) }))
    .filter((r) => r.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, maxModels.found)
    .map((r) => r.m);
}

/** The account that runs `m`, to tell it from a model of the same name another one offers. */
export const accountFor = (catalog: Catalog, m: Model): string | undefined =>
  catalog.models.some((o) => o.name === m.name && o.provider !== m.provider)
    ? instanceIn(catalog, m.provider)?.name
    : undefined;

/** A model in the composer's text: what the message names, and its provider's kind. */
export interface NamedModel extends ModelRef {
  kind: string;
}

/**
 * `m` as a message names it. Its name says whose it is too, as in "GPT 6.3 Astra (Codex 2)", when
 * another account of its kind offers it or `others` has another model of that name, so each name in
 * a message is one model. It's the instance's own name, not the email the menus may show for it.
 */
export function nameModel(catalog: Catalog, m: Model, others: readonly ModelRef[]): NamedModel {
  const kind = instanceIn(catalog, m.provider)?.kind ?? "";
  const twin =
    catalog.models.some(
      (o) =>
        o.name === m.name &&
        o.provider !== m.provider &&
        instanceIn(catalog, o.provider)?.kind === kind,
    ) || others.some((o) => o.name === m.name && (o.backend !== m.provider || o.model !== m.id));
  const listed = listedProviders(catalog.hostId)?.providers;
  const own = listed?.find((p) => p.instance.id === m.provider)?.instance.name;
  const name = twin ? `${m.name} (${own ?? m.provider})` : m.name;
  return { backend: m.provider, model: m.id, name, kind };
}

/**
 * The model of `catalog`'s host that `named` is: itself, or on a host without its account, the same
 * one on another of its provider. Agents added over ACP are each their own provider, so a model of
 * one is no other's. Undefined when the host has none.
 */
function runsNamed(catalog: Catalog, { backend, model, kind }: NamedModel): Model | undefined {
  const same = (m: Model) => m.id === model && m.provider === backend;
  return (
    (instanceIn(catalog, backend)?.enabled ? catalog.known.find(same) : undefined) ??
    (kind === "acp"
      ? undefined
      : catalog.models.find(
          (m) => m.id === model && instanceIn(catalog, m.provider)?.kind === kind,
        ))
  );
}

/** What tells one model on one instance from the rest. */
export const refKey = ({ backend, model }: Pick<ModelRef, "backend" | "model">) =>
  `${backend}/${model}`;

/** What each model a message names goes out as, by its `refKey`: undefined for one that can't. */
export type SentModels = ReadonlyMap<string, ModelRef | undefined>;

/**
 * What `named`, a message's models in order, go out as on `catalog`'s host, whose text then calls
 * each by its name here. New Thread's draft may have moved from another computer since they were
 * named, so two may be one model there, and one may be under another account's name. No two models
 * share a name, one that goes as text alone included. None go without a `catalog`: a host that
 * takes none. A host whose providers haven't loaded is taken to have them all.
 */
export function sentModels(catalog: Catalog | undefined, named: readonly NamedModel[]): SentModels {
  const sent = new Map<string, ModelRef | undefined>(named.map((n) => [refKey(n), undefined]));
  if (!catalog) return sent;
  if (!catalog.instances.length) {
    for (const { backend, model, name } of named)
      sent.set(refKey({ backend, model }), { backend, model, name });
    return sent;
  }
  const found = named.map((n) => ({ n, runs: runsNamed(catalog, n) }));
  const taken: ModelRef[] = found.filter((f) => !f.runs).map((f) => f.n);
  const refs = new Map<string, ModelRef>();
  // Those under their own account keep their names, so the moved ones go around them.
  const moved = (f: (typeof found)[number]) => f.runs?.provider !== f.n.backend;
  for (const { n, runs } of [...found].sort((a, b) => Number(moved(a)) - Number(moved(b)))) {
    if (!runs) continue;
    const at = { backend: runs.provider, model: runs.id };
    let ref = refs.get(refKey(at));
    if (!ref) {
      const free = at.backend === n.backend && !taken.some((o) => o.name === n.name);
      ref = { ...at, name: free ? n.name : nameModel(catalog, runs, taken).name };
      refs.set(refKey(at), ref);
      taken.push(ref);
    }
    sent.set(refKey(n), ref);
  }
  return sent;
}

/** `sent`'s models, once each, in the message's order. */
export const refsOf = (sent: SentModels): ModelRef[] => [
  ...new Set([...sent.values()].filter((ref) => ref !== undefined)),
];

/** Those of `models` that `text` still names, as after an edit: plxd asks nothing of the rest. */
export const stillNamed = (text: string | undefined, models: ModelRef[] | undefined) =>
  models?.filter((m) => text?.includes(`@"${m.name}"`));

export { instanceModels, models, type Model, type Provider };
