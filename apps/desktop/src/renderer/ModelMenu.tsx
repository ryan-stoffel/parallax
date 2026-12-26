import { t } from "i18next";
import { Check, ChevronDown, Cpu, Network, Search, Star } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ToggleEvent,
} from "react";
import { flushSync } from "react-dom";

import type { AgentPermission } from "../protocol/generated/protocol";
import { isNew } from "./catalog";
import {
  prefsKey,
  toggleFavorite,
  useModelPrefs,
  type Catalog,
  type Instance,
  type Model,
  type Provider,
} from "./models";
import { ensureHubs, useHubs } from "./hubs";
import { planOf } from "./PlanLabel";
import { kindOf, listedProviders, loadProviders, logoOf } from "./providers";
import { menuButton, menuHeading, menuPanel, moveFocus, Segmented } from "./ui";

/** Who an instance signs in as: its own account, or a hub's enabled accounts of its kind. */
interface Account {
  email?: string;
  plan?: string;
}

/** An instance's own account, if it has an email or a plan to show. */
function ownAccount(i: Instance): Account[] {
  const email = [i.account, i.name].find((text) => text?.includes("@"));
  return email || i.plan ? [{ ...(email && { email }), ...(i.plan && { plan: i.plan }) }] : [];
}

/** An instance as a choice among its group's: a hub's by its kind, an email before its @. */
const choiceName = (i: Instance) => (i.hub ? kindOf(i.kind).name : i.name.split("@")[0]!);

/** `i`'s name among `all`: short, unless another's short name is the same. */
const uniqueChoiceName = (i: Instance, all: (Instance | undefined)[]) =>
  all.filter((other) => other && choiceName(other) === choiceName(i)).length > 1
    ? i.name
    : choiceName(i);

// The same model can run on two instances, so a model is known by both.
const keyOf = (m: Model) => `${m.provider}/${m.id}`;

/**
 * The group of an instance: its kind, so a provider's accounts share one button, except
 * an ACP agent, which is its own.
 */
const groupOf = (i: Pick<Instance, "id" | "kind" | "hub">) =>
  i.hub ? `hub/${i.hub}` : i.kind === "acp" ? i.id : i.kind;

const tabButton =
  "grid size-6.5 place-items-center rounded-md text-muted-foreground transition-[opacity,background-color] duration-150 opacity-60 hover:opacity-100 aria-disabled:opacity-30! aria-pressed:bg-selected aria-pressed:text-foreground aria-pressed:opacity-100! [&_svg]:size-[15px]";

// A model's or an access level's row: a button over the whole row, with what's at its end laid on it.
const row =
  "group/row relative flex rounded-md transition-colors duration-100 not-has-[[role=menuitemradio][aria-disabled=true]]:has-[:enabled]:hover:bg-hover has-[[role=menuitemradio]:focus-visible]:outline-2 has-[[role=menuitemradio]:focus-visible]:-outline-offset-2 has-[[role=menuitemradio]:focus-visible]:outline-ring";
const rowButton =
  "flex h-7.5 min-w-0 flex-1 items-center gap-2.5 pl-2 text-left text-body focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40 aria-disabled:opacity-40 [&>svg]:size-4 [&>svg]:shrink-0";

/** The mark at the end of the row that's chosen. */
const Chosen = () => (
  <Check
    aria-hidden
    className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-accent"
  />
);

/** The access levels to choose from under the models, in the composer. */
export interface AccessChoice {
  value: AgentPermission;
  /** Each level, its words translated. One with `disabled` can't be picked, and says why. */
  levels: {
    value: AgentPermission;
    label: string;
    description?: string;
    icon?: ReactNode;
    disabled?: string;
    /** What to know before picking it, shown under it. */
    note?: string;
  }[];
  onChange: (value: AgentPermission) => void;
}

/**
 * The model picker: a button showing the chosen model that opens one column. First, a search of the
 * `catalog`'s models beside a button for favorites and one per provider, which filter them. Under it,
 * who the provider signs in as, its email and plan. A provider with more than one account, and a hub
 * with its Claude Code and Codex, has one button, and which of them runs the thread is picked on this
 * line. Then the models, in a list of a fixed height, so nothing moves between providers. Where a
 * provider's models are listed more than once, as for its accounts, Favorites and search also say
 * whose each is. In the composer, `access` follows below a line, so the menu stays open as one is
 * picked, to pick the other too. Enter in the search picks the first match and closes it.
 *
 * A native popover, so Escape and clicking away close it. The models of instances in `unavailable`
 * aren't listed, and the buttons show those instances disabled. What's disabled says why on hover and
 * on keyboard focus, which it still takes. With `locked`,
 * neither the model nor the access can change now, and the menu says why. Opening it asks the host
 * again, so it follows Settings > Providers. Favorites are kept on this device, per host.
 */
export function ModelMenu({
  catalog,
  unavailable = {},
  value: chosen,
  onChange,
  label,
  align,
  access,
  locked,
}: {
  catalog: Catalog;
  /** Instances whose models can't be picked here, by why. */
  unavailable?: Partial<Record<Provider, string>>;
  /** Absent when there's no model to pick, which leaves the menu for `access`. */
  value?: Model;
  onChange: (model: Model) => void;
  /** Names its button, over the model alone. */
  label?: string;
  /** Which of its button's edges the panel lines up with: `end` at the end of a settings row. */
  align?: "start" | "end";
  access?: AccessChoice;
  locked?: string;
}) {
  const all = catalog.models.filter((m) =>
    catalog.instances.some((i) => i.id === m.provider && i.enabled),
  );
  const models = all.filter((m) => !unavailable[m.provider]);
  const prefs = useModelPrefs();
  const hubs = useHubs(catalog.hostId);
  const starred = (m: Model) =>
    !!prefs[prefsKey(catalog.hostId, m.provider)]?.favorites?.includes(m.id);
  const instance = (id: Provider) => catalog.instances.find((i) => i.id === id);
  const logo = (id: Provider) => {
    const found = instance(id);
    return found ? logoOf(found) : kindOf(id).Logo;
  };
  const nameOf = (id: Provider) => instance(id)?.name ?? id;
  const accountsOf = (id: Provider): Account[] => {
    const i = instance(id);
    if (!i) return [];
    if (!i.hub) return ownAccount(i);
    const accounts = hubs?.find((h) => h.id === i.hub)?.accounts ?? [];
    return accounts.filter((a) => !a.disabled && a.provider === i.kind && (a.email || a.plan));
  };
  const group = (id: Provider) => {
    const found = instance(id);
    return found ? groupOf(found) : id;
  };
  // Each group's instances that offer models.
  const listed = [...new Set(all.map((m) => m.provider))];
  const groups = new Map<string, Provider[]>();
  for (const p of listed) groups.set(group(p), [...(groups.get(group(p)) ?? []), p]);
  // The instance a group opens on: the chosen model's, else its first account that can be picked.
  const opening = (key: string) => {
    const ids = groups.get(key) ?? [];
    return chosen && ids.includes(chosen.provider) && !unavailable[chosen.provider]
      ? chosen.provider
      : (ids.find((p) => !unavailable[p]) ?? ids[0]!);
  };
  // A group, or null for Favorites, and the instance its models are listed for.
  const [selectedTab, setTab] = useState<string | null | undefined>(
    chosen && group(chosen.provider),
  );
  const tab =
    selectedTab === null || (selectedTab !== undefined && groups.has(selectedTab))
      ? selectedTab
      : (groups.keys().next().value ?? null);
  const [selectedAccount, setAccount] = useState(chosen?.provider);
  const account =
    selectedAccount &&
    tab &&
    groups.get(tab)?.includes(selectedAccount) &&
    !unavailable[selectedAccount]
      ? selectedAccount
      : tab
        ? opening(tab)
        : (chosen?.provider ?? "");
  const [query, setQuery] = useState("");
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // How many times it has opened: each time, the chosen model is scrolled into view.
  const [opened, setOpened] = useState(0);
  useLayoutEffect(() => {
    if (opened)
      list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
  }, [opened]);
  const hasHub = catalog.instances.some((i) => i.hub);
  // Before the first open, so a hub's accounts are there as it opens.
  useEffect(() => {
    if (hasHub) void ensureHubs(catalog.hostId);
  }, [catalog.hostId, hasHub]);

  const q = query.trim().toLowerCase();
  const shown = models.filter((m) =>
    q ? m.name.toLowerCase().includes(q) : tab === null ? starred(m) : m.provider === account,
  );
  const Logo = chosen ? logo(chosen.provider) : Cpu;
  const mixed = tab === null || !!q;
  // In Favorites and search, a model is one of several with its name and logo when another instance
  // of its kind lists models too.
  const kindOfInstance = (id: Provider) => instance(id)?.kind ?? id;
  const shared = (id: Provider) =>
    listed.some((other) => other !== id && kindOfInstance(other) === kindOfInstance(id));
  // Whose that is, as short as its account choice, so the model's name keeps its room. A hub's says
  // which hub.
  const whose = (id: Provider) => {
    const found = instance(id);
    return found && !found.hub
      ? uniqueChoiceName(found, (groups.get(groupOf(found)) ?? []).map(instance))
      : nameOf(id);
  };
  const choices = mixed ? [] : (groups.get(tab) ?? []);
  const accounts = mixed ? [] : accountsOf(account);
  const accountText = ({ email, plan }: Account) => (
    <>
      {email && <span className="min-w-0 truncate">{email}</span>}
      {email && plan && <span aria-hidden>·</span>}
      {plan && <span className="shrink-0">{planOf(kindOfInstance(account), plan).label}</span>}
    </>
  );
  const level = access?.levels.find((l) => l.value === access.value);

  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={label ?? (chosen ? t("Model: {{model}}", { model: chosen.name }) : undefined)}
        title={
          label ??
          (level &&
            [chosen?.name, t("Access: {{level}}", { level: level.label })]
              .filter(Boolean)
              .join(" · "))
        }
        className={`${menuButton} min-w-0 [&>svg]:-translate-y-[0.5px]`}
      >
        <Logo aria-hidden />
        <span className="composer-model min-w-0 truncate">
          {chosen ? chosen.name.replace(/^Claude /, "") : t("No models available")}
        </span>
        <ChevronDown aria-hidden className="opacity-70" />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => {
          if (e.newState === "open") {
            setTab(chosen && group(chosen.provider));
            setAccount(chosen?.provider);
            setOpened((n) => n + 1);
            // Unless what opened it put the focus on something in it (/permissions).
            if (!e.currentTarget.contains(document.activeElement)) search.current?.focus();
            if (listedProviders(catalog.hostId)) void loadProviders(catalog.hostId);
            if (hasHub) void ensureHubs(catalog.hostId);
          } else setQuery("");
        }}
        onKeyDown={(e) => {
          // In the composer's form, Enter in a field would send the message.
          if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
          moveFocus(e);
        }}
        className={`${menuPanel(align)} model-menu pop-in w-[19.5rem] flex-col overflow-y-auto p-1 [&:popover-open]:flex`}
      >
        {/* More providers than fit beside a usable search take a line of their own. */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-1.5">
          {/* It's focused as the menu opens, so focus doesn't change how it looks. */}
          <label className="flex h-8 min-w-28 flex-1 items-center gap-2.5 pl-2">
            <Search aria-hidden className="size-4 shrink-0 text-faint-foreground" />
            <input
              ref={search}
              type="search"
              aria-label={t("Search models")}
              placeholder={t("Search models…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !q || !shown[0] || locked) return;
                // Drawn first: closing puts the focus on the button, whose tooltip then shows.
                flushSync(() => onChange(shown[0]!));
                menu.current?.hidePopover();
              }}
              className="w-full min-w-0 bg-transparent text-body placeholder:text-faint-foreground focus-visible:outline-none"
            />
          </label>
          <div
            role="group"
            aria-label={t("Provider")}
            className="flex max-w-full flex-wrap justify-end gap-0.5 pr-0.5"
          >
            <button
              type="button"
              aria-label={t("Favorites")}
              aria-pressed={!q && tab === null}
              onClick={() => {
                setTab(null);
                setQuery("");
              }}
              className={`${tabButton} aria-pressed:[&_svg]:fill-current aria-pressed:[&_svg]:text-amber-500`}
            >
              <Star />
            </button>
            {[...groups].map(([key, ids]) => {
              const first = ids[0]!;
              const ProviderLogo = instance(first)?.hub ? Network : logo(first);
              // A group can't be picked only when none of its instances can.
              const why = ids.every((p) => unavailable[p]) ? unavailable[first] : undefined;
              const kind = instance(first)?.kind;
              // One named by its email is named by its kind here, which fits a tooltip.
              const label =
                instance(first)?.hubName ??
                (kind && (ids.length > 1 || nameOf(first).includes("@"))
                  ? kindOf(kind).name
                  : nameOf(first));
              return (
                // Its wrapper has the tooltip, so its name stays its own.
                <span key={key} title={why ?? label} className="flex">
                  <button
                    type="button"
                    aria-label={label}
                    aria-description={why}
                    data-tooltip="off"
                    aria-pressed={!q && tab === key}
                    aria-disabled={!!why || undefined}
                    onClick={() => {
                      if (why) return;
                      setTab(key);
                      setAccount(opening(key));
                      setQuery("");
                    }}
                    className={tabButton}
                  >
                    <ProviderLogo />
                  </button>
                </span>
              );
            })}
          </div>
        </div>
        {locked && <p className="shrink-0 px-2 py-1 text-meta text-faint-foreground">{locked}</p>}
        {/* One height whoever signs in: what they need more than a line for comes off the list. */}
        <div className={`flex min-h-24 shrink flex-col ${access ? "h-41" : "h-64"}`}>
          <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-3 px-2 text-meta text-faint-foreground">
            {choices.length > 1 ? (
              <Segmented
                plain
                label={instance(account)?.hub ? t("Provider") : t("Account")}
                value={account}
                onChange={setAccount}
                options={choices.map((p) => {
                  const found = instance(p);
                  return {
                    value: p,
                    name: (
                      <span className="max-w-28 truncate">
                        {found ? uniqueChoiceName(found, choices.map(instance)) : p}
                      </span>
                    ),
                    disabled: !!unavailable[p],
                    title: unavailable[p] ?? found?.name ?? p,
                  };
                })}
              />
            ) : (
              <span className="min-w-0 truncate font-medium">
                {q
                  ? t("Results")
                  : tab === null
                    ? t("Favorites")
                    : (instance(account)?.hubName ?? kindOf(kindOfInstance(account)).name)}
              </span>
            )}
            {accounts.length === 1 && (
              <span
                data-account
                title={accounts[0]!.email}
                className="ml-auto flex min-w-0 items-center gap-1.5"
              >
                {accountText(accounts[0]!)}
              </span>
            )}
            {/* A hub's, which it picks among by itself. */}
            {accounts.length > 1 && (
              <ul className="flex max-h-13 w-full flex-col overflow-y-auto pb-1">
                {accounts.map((a, i) => (
                  <li
                    key={`${a.email}/${i}`}
                    data-account
                    className="flex h-5 shrink-0 items-center gap-1.5"
                  >
                    {accountText(a)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {/* Starts at its top for each provider, account, and search. */}
          <ul
            key={q ? `?${q}` : tab === null ? "" : account}
            ref={list}
            aria-label={t("Models")}
            className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]"
          >
            {shown.map((m) => {
              const ProviderLogo = logo(m.provider);
              const key = keyOf(m);
              const favorite = starred(m);
              const current = !!chosen && key === keyOf(chosen);
              return (
                // Keyboard focus rings the whole row, star included, in the app's focus ring.
                <li key={key} className={row}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    disabled={!!locked}
                    onClick={() => onChange(m)}
                    className={`${rowButton} pr-15`}
                  >
                    <ProviderLogo aria-hidden />
                    <span title={m.id || undefined} className="truncate">
                      {m.name}
                    </span>
                    {isNew(m) && (
                      <span
                        title={t("Newly released or first discovered in the past week")}
                        className="shrink-0 rounded-full bg-accent/12 px-1.5 text-caption leading-4 font-medium text-accent"
                      >
                        {t("New", { context: "model badge" })}
                      </span>
                    )}
                    {mixed && shared(m.provider) && (
                      <span
                        title={nameOf(m.provider)}
                        className="ml-auto min-w-8 shrink-[4] truncate text-meta text-faint-foreground"
                      >
                        {whose(m.provider)}
                      </span>
                    )}
                  </button>
                  {/* Shown while its row is hovered or focused, or once it's a favorite. */}
                  <button
                    type="button"
                    aria-label={
                      favorite
                        ? t("Unfavorite {{model}}", { model: m.name })
                        : t("Favorite {{model}}", { model: m.name })
                    }
                    aria-pressed={favorite}
                    onClick={() => {
                      toggleFavorite(catalog.hostId, m.provider, m.id);
                      // Its row goes with it, and the focus shouldn't.
                      if (favorite && mixed && !q) search.current?.focus();
                    }}
                    className="absolute top-1/2 right-7 grid size-6 -translate-y-1/2 place-items-center rounded-sm text-faint-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 hover:text-foreground aria-pressed:text-amber-500 aria-pressed:opacity-100 [&_svg]:size-3.5 aria-pressed:[&_svg]:fill-current"
                  >
                    <Star />
                  </button>
                  {current && <Chosen />}
                </li>
              );
            })}
            {shown.length === 0 && (
              <li className="flex h-full flex-col items-center justify-center px-6 pb-2 text-center">
                <span className="text-body font-medium">
                  {q
                    ? t("No matching models")
                    : tab === null
                      ? t("No favorites yet")
                      : t("No models available")}
                </span>
                <span className="text-meta text-faint-foreground">
                  {q
                    ? t("Try another name.")
                    : tab === null
                      ? t("Star a model to keep it here.")
                      : t("Check your providers in Settings.")}
                </span>
              </li>
            )}
          </ul>
        </div>
        {access && (
          <div role="group" aria-label={t("Access")} className="shrink-0">
            <div aria-hidden className="mx-2 my-1 h-px bg-border" />
            <p aria-hidden className={menuHeading}>
              {t("Access")}
            </p>
            {access.levels.map((l) => (
              // As above, the tooltip is around it.
              <div key={l.value} title={l.disabled ?? l.description} className={row}>
                <button
                  type="button"
                  role="menuitemradio"
                  data-access={l.value}
                  aria-checked={l === level}
                  aria-description={l.disabled ?? l.description}
                  aria-disabled={!!locked || !!l.disabled || undefined}
                  onClick={() => {
                    if (!locked && !l.disabled) access.onChange(l.value);
                  }}
                  className={`${rowButton} pr-7 [&>svg]:text-muted-foreground ${l.note ? "h-auto! items-start! py-1.5 [&>svg]:mt-0.5" : ""}`}
                >
                  {l.icon}
                  <span className="min-w-0">
                    <span className="block truncate">{l.label}</span>
                    {l.note && (
                      <span className="mt-0.5 block text-meta leading-snug text-faint-foreground">
                        {l.note}
                      </span>
                    )}
                  </span>
                </button>
                {l === level && <Chosen />}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
