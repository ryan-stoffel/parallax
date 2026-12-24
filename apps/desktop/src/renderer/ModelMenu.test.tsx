// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { Hub } from "../protocol/generated/protocol";
import { loadHubs, setHubAccountEnabled } from "./hubs";
import { ModelMenu, type AccessChoice } from "./ModelMenu";
import type { Catalog, Instance, Model } from "./models";
import { planOf } from "./PlanLabel";
import { loadProviders } from "./providers";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const codex = (id: string, name: string): Instance => ({
  id,
  name,
  kind: "codex",
  enabled: true,
  permissions: [],
  efforts: true,
  orchestrator: false,
});
const model = (provider: string, id: string): Model => ({
  id,
  name: id,
  provider,
  contexts: [],
});

// Three Codex accounts, and Claude.
const catalog: Catalog = {
  hostId: "local",
  known: [],
  instances: [
    { ...codex("claude", "Claude"), kind: "claude" },
    { ...codex("codex", "personal@example.test"), plan: "plus" },
    { ...codex("codex-2", "Work"), account: "work@example.test", plan: "pro" },
    codex("codex-3", "Home"),
  ],
  models: [
    model("claude", "opus"),
    model("codex", "gpt-a"),
    model("codex-2", "gpt-b"),
    model("codex-3", "gpt-c"),
  ],
};

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name) ??
  [...document.querySelectorAll("button")].find((b) => b.textContent === name);
const listed = () =>
  [...document.querySelectorAll('ul [role="menuitemradio"]')].map(
    (item) => item.querySelector("span")?.textContent,
  );
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const choice = (name: string) => radios().find((r) => r.parentElement!.textContent === name);
// Each account's email and plan.
const accounts = () => [...document.querySelectorAll("[data-account]")].map((a) => a.textContent);
const search = (text: string) =>
  act(() => {
    const box = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a provider's accounts share one button and a control that picks one", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(<ModelMenu catalog={catalog} value={catalog.models[0]!} onChange={() => {}} />),
  );

  expect(button("Claude")).toBeDefined();
  // One Codex button, named for the kind, not three named for each instance.
  expect(button("Codex")?.getAttribute("aria-pressed")).not.toBeNull();
  expect(document.querySelectorAll('button[aria-label="Codex 2"]')).toHaveLength(0);

  act(() => button("Codex")!.click());
  expect(radios().map((r) => r.parentElement!.textContent)).toEqual(["personal", "Work", "Home"]);
  // It opens on the first account, with who that is and its plan.
  expect(listed()).toEqual(["gpt-a"]);
  expect(accounts()).toEqual(["personal@example.test·Plus"]);

  act(() => choice("Work")!.click());
  expect(listed()).toEqual(["gpt-b"]);
  expect(accounts()).toEqual(["work@example.test·Pro"]);
  // A row names only its model.
  expect(document.querySelector('ul [role="menuitemradio"]')?.textContent).toBe("gpt-b");
});

test("a lone account shows its email and plan, and its favorites need no account", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const lone: Catalog = {
    hostId: "local",
    known: [],
    instances: [catalog.instances[0]!, catalog.instances[1]!],
    models: catalog.models.slice(0, 2),
  };
  act(() => root!.render(<ModelMenu catalog={lone} value={lone.models[1]!} onChange={() => {}} />));
  expect(radios()).toHaveLength(0);
  expect(accounts()).toEqual(["personal@example.test·Plus"]);

  act(() => button("Favorite gpt-a")!.click());
  act(() => button("Favorites")!.click());
  expect(document.querySelector('ul [role="menuitemradio"]')?.textContent).toBe("gpt-a");
  act(() => button("Unfavorite gpt-a")!.click());
  expect(document.body.textContent).toContain("No favorites yet");
});

test("an account that can't be picked is disabled in the control, saying why", () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <ModelMenu
        catalog={catalog}
        unavailable={{ codex: "Signed out" }}
        value={catalog.models[0]!}
        onChange={() => {}}
      />,
    ),
  );
  act(() => button("Codex")!.click());
  expect(choice("personal")!.disabled).toBe(true);
  expect(choice("personal")!.parentElement!.title).toBe("Signed out");
  expect(listed()).toEqual(["gpt-b"]);
});

test("accounts whose emails start the same keep their full names", () => {
  const same: Catalog = {
    hostId: "local",
    known: [],
    instances: [codex("a", "ryan@one.test"), codex("b", "ryan@two.test")],
    models: [model("a", "gpt-a"), model("b", "gpt-b")],
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<ModelMenu catalog={same} value={same.models[0]!} onChange={() => {}} />));
  expect(radios().map((r) => r.parentElement!.textContent)).toEqual([
    "ryan@one.test",
    "ryan@two.test",
  ]);
});

test("each provider's plans have their name and mark, and an unknown one its id", () => {
  expect(planOf("claude", "max")).toEqual({ label: "Max", mark: "claude-max" });
  expect(planOf("claude", "claude_ultra")).toEqual({ label: "Ultra", mark: "claude-ultra" });
  expect(planOf("codex", "plus")).toEqual({ label: "Plus", mark: "sparkle" });
  expect(planOf("codex", "promax")).toEqual({ label: "Pro", mark: "gem" });
  expect(planOf("codex", "self_serve_business")).toEqual({ label: "Self Serve Business" });
});

test("the button names only the chosen model, not its account", () => {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(<ModelMenu catalog={catalog} value={catalog.models[2]!} onChange={() => {}} />),
  );
  expect(button("Model: gpt-b")?.textContent).toBe("gpt-b");
});

test("a hub has one button and a choice of its providers, separate from local providers", () => {
  const hub: Catalog = {
    ...catalog,
    instances: [
      ...catalog.instances,
      {
        ...codex("hub-claude", "CLIProxyAPI"),
        kind: "claude",
        hub: "home",
        hubName: "CLIProxyAPI",
      },
      { ...codex("hub-codex", "CLIProxyAPI"), hub: "home", hubName: "CLIProxyAPI" },
      { ...codex("disabled", "Disabled"), kind: "pi", enabled: false },
    ],
    models: [
      ...catalog.models,
      model("hub-claude", "claude-upstream"),
      model("hub-codex", "gpt-upstream"),
      model("disabled", "invisible"),
    ],
  };
  Object.assign(window, {
    parallax: { request: vi.fn().mockResolvedValue({ result: { hubs: [] } }) },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<ModelMenu catalog={hub} value={hub.models[0]!} onChange={() => {}} />));
  expect(button("Disabled")).toBeUndefined();
  act(() => button("CLIProxyAPI")!.click());
  expect(listed()).toEqual(["claude-upstream"]);
  expect(radios().map((r) => r.parentElement!.textContent)).toEqual(["Claude Code", "Codex"]);
  act(() => choice("Codex")!.click());
  expect(listed()).toEqual(["gpt-upstream"]);
  // Removing the active source must recover to an existing group's models immediately.
  act(() =>
    root!.render(<ModelMenu catalog={catalog} value={catalog.models[0]!} onChange={() => {}} />),
  );
  expect(listed()).toEqual(["opus"]);
});

test("a hub's runtimes show their enabled accounts, with plans, and follow the hub's list", async () => {
  const metadata: Hub = {
    id: "home",
    name: "CLIProxyAPI",
    url: "http://localhost:8317",
    enabled: true,
    hasManagementKey: true,
    reachable: true,
    claude: "hub-claude",
    codex: "hub-codex",
    claudeModels: [],
    codexModels: [],
    checkedAt: "2026-10-31T00:00:00Z",
    accounts: [
      {
        id: "c",
        provider: "claude",
        email: "claude@example.test",
        plan: "max",
        disabled: false,
        limits: [],
      },
      {
        id: "a",
        provider: "codex",
        email: "personal@example.test",
        plan: "plus",
        disabled: false,
        limits: [],
      },
      { id: "b", provider: "codex", email: "work@example.test", disabled: false, limits: [] },
      { id: "off", provider: "codex", email: "disabled@example.test", disabled: true, limits: [] },
      { id: "no-email", provider: "codex", disabled: false, limits: [] },
    ],
  };
  const answers = (hubs: Hub[]) => (_: string, method: string) =>
    Promise.resolve({
      result: method === "providers/list" ? { providers: [], checkedAt: "" } : { hubs },
    });
  const request = vi.fn().mockImplementation(answers([metadata]));
  Object.assign(window, { parallax: { request } });
  const hub: Catalog = {
    hostId: "hub-emails-test",
    known: [],
    instances: [
      {
        ...codex("hub-claude", "CLIProxyAPI"),
        kind: "claude",
        hub: "home",
        hubName: "CLIProxyAPI",
      },
      { ...codex("hub-codex", "CLIProxyAPI"), hub: "home", hubName: "CLIProxyAPI" },
    ],
    models: [model("hub-claude", "Claude Opus 5.5"), model("hub-codex", "GPT 6.1 Terra")],
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  // Read before the first open, and not again within 30 s.
  await act(async () => {
    root!.render(<ModelMenu catalog={hub} value={hub.models[0]!} onChange={() => {}} />);
  });
  const hubLists = () => request.mock.calls.filter(([, method]) => method === "hubs/list");
  expect(hubLists()).toEqual([["hub-emails-test", "hubs/list", { refresh: false }]]);
  const opened = () =>
    document
      .querySelector(".model-menu")!
      .dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  await act(async () => {
    opened();
  });
  expect(hubLists()).toHaveLength(1);
  expect(accounts()).toEqual(["claude@example.test·Max"]);
  act(() => choice("Codex")!.click());
  expect(listed()).toEqual(["GPT 6.1 Terra"]);
  expect(accounts()).toEqual(["personal@example.test·Plus", "work@example.test"]);

  // Turning an account off shows at once, and asks for the host's instances again.
  request.mockClear();
  request.mockImplementation(
    answers([{ ...metadata, accounts: metadata.accounts.filter((a) => a.id !== "b") }]),
  );
  await act(async () => {
    await setHubAccountEnabled("hub-emails-test", "home", "b", false);
  });
  expect(accounts()).toEqual(["personal@example.test·Plus"]);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith("hub-emails-test", "providers/list", { refresh: true }),
  );

  // Without management metadata no account identity is invented.
  request.mockImplementation(answers([{ ...metadata, accounts: [], hasManagementKey: false }]));
  await act(async () => {
    await loadHubs("hub-emails-test", true);
  });
  expect(accounts()).toEqual([]);

  // An older metadata request must not undo a newer account settings response.
  let finishOld!: (answer: { result: { hubs: Hub[] } }) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  const stale = loadHubs("hub-emails-test", true);
  request.mockImplementation(answers([metadata]));
  await act(async () => {
    await setHubAccountEnabled("hub-emails-test", "home", "b", true);
  });
  await act(async () => {
    finishOld({ result: { hubs: [] } });
    await stale;
  });
  expect(accounts()).toEqual(["personal@example.test·Plus", "work@example.test"]);
});

test("opening the picker asks a host with listed providers for them again", async () => {
  const request = vi.fn().mockResolvedValue({ result: { providers: [], checkedAt: "" } });
  Object.assign(window, { parallax: { request } });
  const hostCatalog = { ...catalog, hostId: "open-sync-test" };
  await loadProviders("open-sync-test");
  request.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <ModelMenu catalog={hostCatalog} value={catalog.models[0]!} onChange={() => {}} />,
    ),
  );
  expect(request).not.toHaveBeenCalled();
  await act(async () => {
    document
      .querySelector(".model-menu")!
      .dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  });
  expect(request).toHaveBeenCalledExactlyOnceWith("open-sync-test", "providers/list", {
    refresh: false,
  });
});

test("Enter picks a searched model, but with nothing typed it keeps the model and sends nothing", () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const onChange = vi.fn();
  act(() =>
    root!.render(<ModelMenu catalog={catalog} value={catalog.models[1]!} onChange={onChange} />),
  );
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  const enter = () => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => {
      search.dispatchEvent(event);
    });
    return event;
  };
  expect(enter().defaultPrevented).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      catalog.models[0]!.name,
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(enter().defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(catalog.models[0]);
});

const level = (value: string) =>
  document.querySelector<HTMLButtonElement>(`[data-access="${value}"]`)!;
/** The menu as the composer has it: a pick is kept, and Codex has no Plan. */
function InComposer({ locked, note }: { locked?: string; note?: string }) {
  const [value, setValue] = useState(catalog.models[0]!);
  const [wanted, setWanted] = useState<AccessChoice["value"]>("plan");
  const lacksPlan = value.provider !== "claude";
  return (
    <ModelMenu
      catalog={catalog}
      value={value}
      onChange={setValue}
      locked={locked}
      access={{
        value: lacksPlan && wanted === "plan" ? "edit" : wanted,
        levels: [
          { value: "manual", label: "Supervised", description: "Asks first.", note },
          { value: "edit", label: "Auto-accept edits" },
          { value: "plan", label: "Plan", disabled: lacksPlan ? "Codex has none" : undefined },
        ],
        onChange: setWanted,
      }}
    />
  );
}
const render = (props: Parameters<typeof InComposer>[0] = {}) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root!.render(<InComposer {...props} />));
  const hide = vi.fn();
  document.querySelector<HTMLElement>(".model-menu")!.hidePopover = hide;
  return { hide, opener: document.querySelector<HTMLButtonElement>("button[popovertarget]")! };
};

test("a click on a model or an access level leaves the menu open, so both can be picked", () => {
  const { hide, opener } = render();
  expect(opener.title).toBe("opus · Access: Plan");
  act(() => button("Codex")!.click());
  act(() => document.querySelector<HTMLElement>('ul [role="menuitemradio"]')!.click());
  // Codex has no Plan, so the level it falls to is the one checked.
  expect(opener.title).toBe("gpt-a · Access: Auto-accept edits");
  expect(level("edit").getAttribute("aria-checked")).toBe("true");
  expect(level("plan").getAttribute("aria-checked")).toBe("false");
  act(() => level("manual").click());
  expect(opener.title).toBe("gpt-a · Access: Supervised");
  // It stays on the same provider and account too.
  expect(listed()).toEqual(["gpt-a"]);
  expect(hide).not.toHaveBeenCalled();
});

test("Enter in the search picks the first match and closes the menu", () => {
  const { hide, opener } = render();
  search("gpt");
  expect(listed()).toEqual(["gpt-a", "gpt-b", "gpt-c"]);
  act(
    () =>
      void document
        .querySelector('input[type="search"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(opener.getAttribute("aria-label")).toBe("Model: gpt-a");
  expect(hide).toHaveBeenCalledOnce();
});

test("favorites and search say whose a model is when its provider has several accounts", () => {
  render();
  search("o");
  expect(
    [...document.querySelectorAll('ul [role="menuitemradio"]')].map((r) => r.textContent),
  ).toEqual(["opus"]);
  search("gpt-b");
  expect(document.querySelector('ul [role="menuitemradio"]')!.textContent).toBe("gpt-bWork");
  // One named by its email goes by what's before the @, as its choice does, with the rest on hover.
  search("gpt-a");
  const whose = document.querySelector('ul [role="menuitemradio"] > span:last-of-type')!;
  expect(whose.textContent).toBe("personal");
  expect(whose.getAttribute("title")).toBe("personal@example.test");
  // A provider's button ends the search.
  act(() => button("Claude")!.click());
  expect(listed()).toEqual(["opus"]);
});

test("a level the provider lacks is there to focus and read why, but does nothing", () => {
  render({ note: "This host's plxd can't show those requests, so they're denied." });
  expect(level("plan").getAttribute("aria-disabled")).toBeNull();
  expect(level("manual").parentElement!.title).toBe("Asks first.");
  // What limits a level that can be picked is there to read.
  expect(level("manual").textContent).toContain("so they're denied");
  act(() => button("Codex")!.click());
  act(() => document.querySelector<HTMLElement>('ul [role="menuitemradio"]')!.click());
  expect(level("plan").getAttribute("aria-disabled")).toBe("true");
  expect(level("plan").getAttribute("aria-description")).toBe("Codex has none");
  // Its tooltip, on hover and on focus.
  expect(level("plan").parentElement!.title).toBe("Codex has none");
  // The arrows reach it: Down from the level before it.
  level("edit").focus();
  act(
    () =>
      void level("edit").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
  );
  expect(document.activeElement).toBe(level("plan"));
  act(() => level("manual").click());
  act(() => level("plan").click());
  expect(level("manual").getAttribute("aria-checked")).toBe("true");
});

test("a provider that can't be picked is there to focus and read why, but does nothing", () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <ModelMenu
        catalog={catalog}
        value={catalog.models[0]!}
        onChange={() => {}}
        unavailable={Object.fromEntries(
          ["codex", "codex-2", "codex-3"].map((id) => [id, "Start a new thread"]),
        )}
      />,
    ),
  );
  const codexButton = button("Codex") as HTMLButtonElement;
  expect(codexButton.disabled).toBe(false);
  expect(codexButton.getAttribute("aria-disabled")).toBe("true");
  expect(codexButton.getAttribute("aria-description")).toBe("Start a new thread");
  expect(codexButton.parentElement!.title).toBe("Start a new thread");
  act(() => codexButton.click());
  expect(listed()).toEqual(["opus"]);
  expect(codexButton.getAttribute("aria-pressed")).toBe("false");
});

test("locked, the menu says why and nothing in it can be picked, but it can be looked through", () => {
  const { opener } = render({ locked: "It can change once it finishes" });
  expect(opener.disabled).toBe(false);
  expect(document.querySelector(".model-menu")!.textContent).toContain(
    "It can change once it finishes",
  );
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  expect(rows()).toHaveLength(4);
  const off = (r: HTMLButtonElement) => r.disabled || r.getAttribute("aria-disabled") === "true";
  expect(rows().every(off)).toBe(true);
  act(() => level("manual").click());
  expect(opener.title).toBe("opus · Access: Plan");
  act(() => button("Codex")!.click());
  expect(listed()).toEqual(["gpt-a"]);
  search("gpt");
  act(
    () =>
      void document
        .querySelector('input[type="search"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(opener.getAttribute("aria-label")).toBe("Model: opus");
});

test("with no model to pick, the access can still be", () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const onChange = vi.fn();
  act(() =>
    root!.render(
      <ModelMenu
        catalog={{ ...catalog, models: [] }}
        onChange={() => {}}
        access={{
          value: "edit",
          levels: [
            { value: "manual", label: "Supervised" },
            { value: "edit", label: "Auto-accept edits" },
          ],
          onChange,
        }}
      />,
    ),
  );
  const opener = document.querySelector<HTMLButtonElement>("button[popovertarget]")!;
  expect(opener.textContent).toBe("No models available");
  expect(opener.title).toBe("Access: Auto-accept edits");
  act(() => level("manual").click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("manual");
});

test("the arrow keys go through the models, then the access levels", () => {
  render();
  const key = (name: string) =>
    act(
      () =>
        void document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true }),
        ),
    );
  document.querySelector<HTMLElement>('input[type="search"]')!.focus();
  key("ArrowDown");
  expect(document.activeElement!.textContent).toBe("opus");
  key("ArrowDown");
  expect(document.activeElement).toBe(level("manual"));
  key("ArrowUp");
  key("ArrowUp");
  expect(document.activeElement).toBe(level("plan"));
});
