// @vitest-environment happy-dom
import { expect, test, vi } from "vite-plus/test";

import type { Screen } from "./hosted/Boot";
import { HOSTED_BUILDS } from "./hosted/builds";
import type { Reached } from "./hosted/flow";

// PLX-1656: a document preview's CSS can't restyle the code on the first computer's confirm
// screen, since nothing that renders a preview has loaded while that screen shows. Each module
// below records when it loads.
const loaded = vi.hoisted(() => [] as string[]);
vi.mock("./main", () => (loaded.push("main"), {}));
vi.mock("./documents", () => (loaded.push("documents"), {}));
vi.mock("./DocumentView", () => (loaded.push("DocumentView"), {}));
vi.mock("./FileCards", () => (loaded.push("FileCards"), {}));
vi.mock("./docx", () => (loaded.push("docx"), {}));
vi.mock("./pptx", () => (loaded.push("pptx"), {}));
vi.mock("./xlsx", () => (loaded.push("xlsx"), {}));
vi.mock("docx-preview", () => (loaded.push("docx-preview"), {}));

// The first computer's flow, held on its compare screen until the test lets it through.
const flow = vi.hoisted(() => ({ through: undefined as ((reached: Reached) => void) | undefined }));
vi.mock("./hosted/flow", () => ({
  relayProblem: () => "",
  reach: (env: { show: (screen: Screen) => Promise<unknown> }) => {
    void env.show({ kind: "compare", name: "Studio", code: "123456" });
    return new Promise<Reached>((resolve) => (flow.through = resolve));
  },
}));
// Past the confirm screen, a socket that never opens.
vi.mock("./hosted/relay", () => ({
  listHosts: vi.fn(),
  post: vi.fn(),
  openSocket: () => new Promise(() => {}),
}));
vi.mock("./hosted/store", () => ({
  load: async () => ({ hosts: {}, token: { token: "t", expiresAt: Date.now() + 60_000 } }),
  save: async () => {},
}));

test("nothing that renders a document preview loads while the confirm screen shows", async () => {
  vi.stubGlobal("__PARALLAX_HOSTED__", HOSTED_BUILDS.staging);
  document.body.innerHTML = `<div id="boot"></div><div id="root"></div>`;
  await import("./hosted");
  await vi.waitFor(() => expect(document.body.textContent).toContain("123 456"));
  expect(document.body.textContent).toContain("Is this code on a device you use?");
  expect(loaded).toEqual([]);

  // Confirmed and allowed: the app loads.
  flow.through!({ hostId: "h1", name: "Studio", session: "s" } as Reached);
  await vi.waitFor(() => expect(loaded).toEqual(["main"]));
  expect(document.getElementById("boot")).toBeNull();
});
