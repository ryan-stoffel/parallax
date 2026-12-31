import { expect, test } from "vite-plus/test";

import type { ProviderInfo, ProviderInstance } from "../protocol/generated/protocol";
import { hubModelName, isNew } from "./catalog";
import {
  catalogOf,
  instanceModels,
  modelsFor,
  nameModel,
  refsOf,
  sentModels,
  stillNamed,
  typingModel,
  type NamedModel,
} from "./models";
import { knownModel } from "./Subagents";

const info = (instance: Partial<ProviderInstance>, rest: Partial<ProviderInfo> = {}) =>
  ({
    instance: { kind: "acp", name: "", enabled: true, args: [], env: [], models: [], ...instance },
    installed: true,
    models: [],
    permissions: ["edit"],
    efforts: false,
    orchestrator: false,
    ...rest,
  }) as ProviderInfo;

test("a host's catalog is its instances' models, in this device's order, without hidden ones", () => {
  const listed = [
    info({ id: "codex", kind: "codex", name: "Codex" }, { efforts: true }),
    info(
      { id: "router", kind: "openRouter", name: "OpenRouter", enabled: false },
      { models: [{ id: "qwen/qwen3", name: "Qwen 3" }] },
    ),
    info(
      { id: "gemini", name: "Gemini", models: [{ id: "gemini-3", name: "Gemini 3" }] },
      { models: [{ id: "gemini-3", name: "Gemini 3 (found)" }] },
    ),
  ];
  const catalog = catalogOf(
    "mini",
    listed,
    {
      "mini/codex": { order: ["gpt-5.5", "gpt-6-sol"], hidden: ["gpt-6.1-sol"] },
      // Another host's choices don't apply.
      "local/router": { hidden: ["qwen/qwen3"] },
    },
    ["codex"],
  );

  expect(catalog.instances.map((i) => [i.id, i.name, i.enabled, i.efforts])).toEqual([
    ["codex", "Codex", true, true],
    ["router", "OpenRouter", false, false],
    ["gemini", "Gemini", true, false],
  ]);
  const codex = catalog.models.filter((m) => m.provider === "codex");
  // Ordered ones first, then the rest in the built-in order, with their context and fast data.
  expect(codex.slice(0, 3).map((m) => m.id)).toEqual(["gpt-5.5", "gpt-6-sol", "gpt-6-astra"]);
  expect(codex.some((m) => m.id === "gpt-6.1-sol")).toBe(false);
  expect(codex[0]).toMatchObject({ contexts: [272_000], fast: true });
  // A model plxd found and the user added is listed once, as plxd named it, and is custom.
  expect(catalog.models.filter((m) => m.provider !== "codex")).toEqual([
    { id: "gemini-3", name: "Gemini 3 (found)", provider: "gemini", contexts: [], custom: true },
  ]);
});

test("a hub's instances offer only the hub's models, with readable names and unchanged upstream IDs", () => {
  const hub = (id: string, kind: string, models: string[]) =>
    info(
      { id, kind: kind as ProviderInstance["kind"], name: "Work Codex" },
      { hub: "home", models: models.map((m) => ({ id: m, name: m })) },
    );
  const catalog = catalogOf(
    "local",
    [
      hub("home-claude", "claude", ["claude-opus-5-5"]),
      hub("home-codex", "codex", ["gpt-6-sol", "gemini-3-pro"]),
    ],
    {},
    [],
  );
  expect(catalog.instances.map((i) => i.hubName)).toEqual(["Work Codex", "Work Codex"]);
  expect(catalog.models.map((m) => [m.provider, m.id, m.name])).toEqual([
    ["home-claude", "claude-opus-5-5", "Claude Opus 5.5"],
    ["home-codex", "gpt-6-sol", "GPT 6 Sol"],
    ["home-codex", "gemini-3-pro", "Gemini 3 Pro"],
  ]);
});

test("an older plxd's catalog is the built-in one, turned off as this computer says", () => {
  const catalog = catalogOf("local", undefined, {}, ["cursor"]);
  expect(catalog.instances.map((i) => [i.id, i.enabled])).toEqual([
    ["claude", true],
    ["codex", true],
    ["cursor", false],
  ]);
  expect(catalog.models[0]).toMatchObject({ id: "claude-opus-5-5", provider: "claude" });
});

test("an instance that lists no models offers its agent's default, which sends no model", () => {
  const models = instanceModels(info({ id: "amp", name: "Amp" }));
  expect(models.map((m) => [m.id, m.name, m.provider])).toEqual([["", "Default model", "amp"]]);
});

test("a reported model is its exact id before a longer one's prefix (PLX-495)", () => {
  expect(knownModel("claude-opus-5-5-medium")?.provider).toBe("cursor");
  expect(knownModel("claude-opus-5-5[1m]")?.provider).toBe("claude");
  expect(knownModel("claude-haiku-4-5-20251001")?.provider).toBe("claude");
  // A dated id is never taken for a shorter model (PLX-715).
  expect(knownModel("claude-sonnet-5-5-20261001")?.name).toBe("Claude Sonnet 5.5");
  expect(knownModel("claude-haiku-5-5-20261001")?.name).toBe("Claude Haiku 5.5");
});

test("a model is New for the week after its release", () => {
  const m = { id: "m", name: "M", provider: "claude", contexts: [], released: "2026-10-20" };
  expect(isNew(m, Date.parse("2026-10-20"))).toBe(true);
  expect(isNew(m, Date.parse("2026-10-26T23:59:59Z"))).toBe(true);
  expect(isNew(m, Date.parse("2026-10-27"))).toBe(false);
  expect(isNew({ ...m, released: undefined }, Date.parse("2026-10-20"))).toBe(false);
});

test("an account named by its email keeps it in the catalog", () => {
  const listed = [
    info({ id: "codex", kind: "codex", name: "Codex" }, { account: "ryan@example.com" }),
    info({ id: "work", kind: "codex", name: "Work" }, { account: "work@example.com" }),
  ];
  const [signedIn, named] = catalogOf("local", listed, {}, []).instances;
  expect(signedIn!.name).toBe("ryan@example.com");
  expect(named!.name).toBe("Work");
});

test("the catalog offers only instances that are on and can run", () => {
  const model = { models: [{ id: "m", name: "M" }] };
  const providers = [
    info({ id: "ready", kind: "codex" }, { ...model, signedIn: true }),
    info({ id: "unknown", kind: "pi" }, model),
    info({ id: "off", kind: "pi", enabled: false }, { ...model, signedIn: true }),
    info({ id: "out", kind: "claude" }, { ...model, signedIn: false }),
    info({ id: "missing", kind: "opencode" }, { ...model, installed: false }),
    info({ id: "free", kind: "cursor" }, { ...model, note: "[plan_required] Upgrade to Pro." }),
  ];
  const offered = (list: ProviderInfo[]) => [
    ...new Set(catalogOf("local", list, {}, []).models.map((m) => m.provider)),
  ];
  expect(offered(providers)).toEqual(["ready", "unknown"]);
  // A hub that answers but has no models leaves nothing to pick, so it doesn't count as running.
  expect(
    offered([
      info({ id: "out", kind: "claude" }, { ...model, signedIn: false }),
      info({ id: "hub", kind: "codex" }, { hub: "home", signedIn: true }),
    ]),
  ).toEqual(["out"]);
  // Nor does one whose models are all hidden.
  const signedOutAndHidden = [
    info({ id: "out", kind: "claude" }, { ...model, signedIn: false }),
    info({ id: "codex", kind: "codex" }, { ...model, signedIn: true }),
  ];
  expect(
    catalogOf("local", signedOutAndHidden, { "local/codex": { hidden: ["m"] } }, []).models.map(
      (m) => m.provider,
    ),
  ).toEqual(["out"]);
  // Signed out of everything, the composer still has a model to send with.
  expect(offered([info({ id: "out", kind: "claude" }, { ...model, signedIn: false })])).toEqual([
    "out",
  ]);
});

test("a catalog knows the models it doesn't offer, for an open thread on them", () => {
  const catalog = catalogOf(
    "local",
    [
      info({ id: "ready", kind: "codex" }, { models: [{ id: "m", name: "M" }], signedIn: true }),
      info({ id: "out", kind: "claude" }, { models: [{ id: "o", name: "Opus" }], signedIn: false }),
    ],
    {},
    [],
  );
  expect(catalog.models.map((m) => m.id)).toEqual(["m"]);
  expect(catalog.known.find((m) => m.id === "o")?.name).toBe("Opus");
});

test("a hub drops routed image models, and dates only snapshots that share a label", () => {
  const names = instanceModels(
    info(
      { id: "hub-claude", kind: "claude" },
      {
        hub: "home",
        models: [
          "team/gpt-image-2",
          "team/codex-auto-review",
          "claude-opus-4-5-20251101",
          "claude-opus-4-5",
          "claude-sonnet-4-5-20250929",
        ].map((id) => ({ id, name: id })),
      },
    ),
  ).map((m) => m.name);
  expect(names).toEqual(["Claude Sonnet 4.5", "Claude Opus 4.5 20251101", "Claude Opus 4.5"]);
});

test("a hub lists agent models newest first, without its image models", () => {
  const models = instanceModels(
    info(
      { id: "hub-codex", kind: "codex" },
      {
        hub: "home",
        models: [
          "gpt-oss-120b",
          "gpt-image-2.5",
          "gpt-5.6-sol",
          "codex-auto-review",
          "gpt-6.1-terra",
        ].map((id) => ({ id, name: id })),
      },
    ),
  );
  expect(models.map((m) => m.name)).toEqual(["GPT 6.1 Terra", "GPT 5.6 Sol", "GPT OSS 120B"]);
});

test("discovered models define availability and names without a catalog edit", () => {
  const models = instanceModels(
    info(
      { id: "codex", kind: "codex" },
      {
        models: [
          { id: "brand-new-model", name: "An upstream name" },
          { id: "gpt-6-sol", name: "Upstream Sol" },
        ],
      },
    ),
  );
  expect(models.map((m) => [m.id, m.name])).toEqual([
    ["brand-new-model", "An upstream name"],
    ["gpt-6-sol", "Upstream Sol"],
  ]);
  expect(models[1]!.fast).toBe(true);
  expect(isNew({ ...models[0]!, released: "2099-01-01" }, Date.parse("2026-10-31"))).toBe(false);
});

test("hub display names format raw slugs without rewriting routes, dates, or custom labels", () => {
  for (const [id, expected] of [
    ["gpt-6.1-terra", "GPT 6.1 Terra"],
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["claude-sonnet-4-5-20250929", "Claude Sonnet 4.5"],
    ["claude-3-5-haiku-20241022", "Claude 3.5 Haiku"],
    ["gemini-3-pro-preview", "Gemini 3 Pro Preview"],
    ["gpt-oss-120b", "GPT OSS 120B"],
    ["team/gpt-6.1-terra", "team/GPT 6.1 Terra"],
    ["gemini-3-pro-2026-10-31", "Gemini 3 Pro 2026-10-31"],
  ])
    expect(hubModelName({ id: id!, name: id! })).toBe(expected);
  expect(hubModelName({ id: "gpt-6.1-terra", name: "Terra (recommended)" })).toBe(
    "Terra (recommended)",
  );
  expect(hubModelName({ id: "gpt-6.1-terra", name: "my-custom-alias" })).toBe("my-custom-alias");
  expect(hubModelName({ id: "gpt-6.1-terra", name: "GPT-6.1 Terra" })).toBe("GPT-6.1 Terra");
});

// Two Codex accounts and Claude, for naming models with `@` (0110).
const accounts = catalogOf(
  "naming",
  [
    info(
      { id: "claude", kind: "claude", name: "Claude" },
      { models: [{ id: "claude-fable-5-2", name: "Fable 5.2" }] },
    ),
    ...["codex", "codex-2"].map((id) =>
      info(
        { id, kind: "codex", name: id === "codex" ? "Codex" : "Codex 2" },
        {
          account: `${id}@example.com`,
          models: [
            { id: "gpt-6.3-astra", name: "GPT 6.3 Astra" },
            { id: "gpt-6-luna", name: "GPT-6 Luna" },
          ],
        },
      ),
    ),
  ],
  {},
  [],
);
const found = (query: string) => modelsFor(accounts, query).map((m) => `${m.provider}/${m.name}`);

test("@ finds models by name, by a word of it, and by account, with each provider's first when nothing is typed", () => {
  expect(found("")).toEqual([
    "claude/Fable 5.2",
    "codex/GPT 6.3 Astra",
    "codex-2/GPT 6.3 Astra",
    "codex/GPT-6 Luna",
  ]);
  expect(found("gpt 6.3 a")).toEqual(["codex/GPT 6.3 Astra", "codex-2/GPT 6.3 Astra"]);
  expect(found("gpt 6 l")).toEqual(["codex/GPT-6 Luna", "codex-2/GPT-6 Luna"]);
  expect(found("5.2")).toEqual(["claude/Fable 5.2"]);
  expect(found("claude")).toEqual(["claude/Fable 5.2"]);
  expect(found("codex-2 luna")).toEqual(["codex-2/GPT-6 Luna"]);
  expect(found("stra")).toEqual([]);
});

test("a space goes on with an @ only while it spells a model's name", () => {
  for (const query of ["gpt ", "GPT 6.3 as", "fable 5.2", "claude fable"])
    expect(typingModel(accounts, query), query).toBe(true);
  for (const query of ["gpt 6.3 astra ", "fable 5.2 please", "src/a.ts and", "able 5"])
    expect(typingModel(accounts, query), query).toBe(false);
});

test("a named model says whose it is when another account offers it, never by email", () => {
  const [fable, astra, other] = modelsFor(accounts, "");
  expect(nameModel(accounts, fable!, []).name).toBe("Fable 5.2");
  expect(nameModel(accounts, astra!, []).name).toBe("GPT 6.3 Astra (Codex)");
  expect(nameModel(accounts, other!, []).name).toBe("GPT 6.3 Astra (Codex 2)");
  // One of the same name from another provider is already in the message.
  const named = { backend: "router", model: "fable", name: "Fable 5.2" };
  expect(nameModel(accounts, fable!, [named]).name).toBe("Fable 5.2 (Claude)");
});

const named = (backend: string, model: string, kind: string, name = "It"): NamedModel => ({
  backend,
  model,
  name,
  kind,
});

test("a named model runs on its account, on another of its provider where it's missing, or not at all", () => {
  const backendOf = (...n: Parameters<typeof named>) =>
    refsOf(sentModels(accounts, [named(...n)]))[0]?.backend;
  expect(backendOf("codex-2", "gpt-6-luna", "codex")).toBe("codex-2");
  expect(backendOf("work", "gpt-6-luna", "codex")).toBe("codex");
  expect(backendOf("work", "gpt-6-luna", "claude")).toBeUndefined();
  expect(backendOf("claude", "gone", "claude")).toBeUndefined();
  // Before the host's providers load, it's taken to have it.
  const loading = catalogOf("naming", [], {}, []);
  expect(refsOf(sentModels(loading, [named("work", "gone", "claude")]))).toHaveLength(1);
  // A host that takes no models gets none.
  expect(refsOf(sentModels(undefined, [named("codex", "gpt-6-luna", "codex")]))).toEqual([]);
});

test("an agent added over ACP doesn't stand in for another with the same model", () => {
  const gemini = info({ id: "gemini", name: "Gemini" }, { models: [{ id: "auto", name: "Auto" }] });
  const host = catalogOf("acp", [gemini], {}, []);
  expect(refsOf(sentModels(host, [named("kimi", "auto", "acp")]))).toEqual([]);
  expect(refsOf(sentModels(host, [named("gemini", "auto", "acp")]))).toHaveLength(1);
});

test("two named models that are one on this host go out once, under one name of its own", () => {
  const one = catalogOf(
    "one",
    [
      info(
        { id: "main", kind: "codex", name: "Codex" },
        { models: [{ id: "astra", name: "Astra" }] },
      ),
    ],
    {},
    [],
  );
  const [a, b] = ["a", "b"].map((id) => named(id, "astra", "codex", `Astra (${id})`));
  const sent = sentModels(one, [a!, b!]);
  const astra = { backend: "main", model: "astra", name: "Astra" };
  expect(refsOf(sent)).toEqual([astra]);
  expect([...sent.values()]).toEqual([astra, astra]);
  // One keeping its own account keeps its name, and another that goes as text keeps it too.
  const gone = named("x", "gone", "claude", "Astra");
  expect(refsOf(sentModels(one, [gone, a!]))[0]!.name).toBe("Astra (Codex)");
  expect(refsOf(sentModels(one, [a!, named("main", "astra", "codex", "Mine")]))).toEqual([
    { ...astra, name: "Mine" },
  ]);
});

test("an edit keeps the models its text still names", () => {
  const models = [named("a", "a", "codex", "A"), named("b", "b", "codex", "B")];
  expect(stillNamed('Ask @"B" and A', models)).toEqual([models[1]]);
});
