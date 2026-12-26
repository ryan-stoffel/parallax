// @vitest-environment happy-dom
import { expect, test, vi } from "vite-plus/test";

import type { ProviderInfo, ProviderInstance } from "../protocol/generated/protocol";
import { agents, plan, setUpAgents } from "./firstRun";
import { listedProviders, loadProviders } from "./providers";

/** An agent's instance as setup adds it, with `found` and any `change` the user made. */
const info = (
  id: string,
  found: Partial<ProviderInfo> & { enabled?: boolean } = {},
  change: Partial<ProviderInstance> = {},
): ProviderInfo => {
  const { enabled = false, ...rest } = found;
  const agent = agents.find((a) => a.id === id)!;
  return {
    instance: {
      id,
      kind: agent.kind,
      name: agent.name,
      enabled,
      args: agent.args ?? [],
      env: agent.env ?? [],
      models: [],
      ...change,
    },
    installed: true,
    models: [],
    permissions: [],
    efforts: false,
    orchestrator: false,
    ...rest,
  };
};

test("turns on what's ready, turns off what's signed out, and removes what isn't installed", () => {
  const { remove, save } = plan([
    info("claude", { enabled: true, signedIn: false }),
    info("codex", { signedIn: true }),
    info("opencode"),
    info("pi", { installed: false }),
    info("hermes", { installed: false, installing: true }),
  ]);
  expect(remove).toEqual(["pi"]);
  // Turning on first, so the host always keeps one on.
  expect(save.map((i) => [i.id, i.enabled])).toEqual([
    ["codex", true],
    ["opencode", true],
    ["claude", false],
  ]);
});

test("with none ready, leaves the host's instances on", () => {
  const { remove, save } = plan([
    info("claude", { enabled: true, signedIn: false }),
    info("cursor", { installed: false }),
  ]);
  expect(remove).toEqual(["cursor"]);
  expect(save).toEqual([]);
});

test("leaves alone any instance the user made or changed", () => {
  const work = info("claude", { installed: false }, { id: "claude-work", program: "/opt/claude" });
  const keyed = info(
    "codex",
    { enabled: true, signedIn: false },
    { env: [{ name: "OPENAI_API_KEY", secret: true }] },
  );
  const { remove, save } = plan([work, keyed, info("opencode")]);
  expect(remove).toEqual([]);
  expect(save.map((i) => [i.id, i.enabled])).toEqual([["opencode", true]]);
});

test("setting up takes a check already on its way as its first list, and checks none twice", async () => {
  let providers = [info("claude", { enabled: true, signedIn: true })];
  const request = vi.fn(
    async (
      _host: string,
      method: string,
      params: { refresh?: boolean; id?: string; instance?: ProviderInstance },
    ) => {
      const { instance, id, refresh } = params;
      if (refresh) await new Promise((done) => setTimeout(done));
      if (instance) providers = [...providers, info(instance.id, { installed: false })];
      if (method === "providers/remove") providers = providers.filter((p) => p.instance.id !== id);
      return { result: { providers, checkedAt: "2026-12-24T00:00:00Z" } };
    },
  );
  Object.assign(window, { parallax: { request } });
  void loadProviders("setup-test", true);
  expect(await setUpAgents("setup-test")).toBeUndefined();
  const lists = request.mock.calls.filter(([, method]) => method === "providers/list");
  expect(lists.map(([, , { refresh }]) => refresh)).toEqual([true, false]);
  expect(listedProviders("setup-test")!.providers.map((p) => p.instance.id)).toEqual(["claude"]);
});
