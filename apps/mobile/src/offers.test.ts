import { expect, test, vi } from "vitest";

import { begin } from "./fakeReact";
import type { Computer } from "./fleet";
import { mentionCatalog, useOffers } from "./offers";

vi.mock("react", async (actual) => ({
  ...(await actual<object>()),
  ...(await import("./fakeReact")).hooks,
}));

test("a computer's provider list asked during a short drop is asked again once it's back", async () => {
  let down = true;
  const request = vi.fn(async () =>
    down
      ? { error: { code: -32603, message: "not connected" } }
      : {
          result: {
            providers: [
              {
                instance: { id: "work", name: "Work", kind: "codex", enabled: true, models: [] },
                models: [],
              },
            ],
          },
        },
  );
  vi.stubGlobal("window", { parallax: { request } });
  const computer = (connectedNow: boolean, id = "a") =>
    ({
      machine: { id },
      shownConnected: true,
      connectedNow,
      view: { capabilities: { providers: {} } },
    }) as unknown as Computer;
  const render = (connectedNow: boolean, id?: string) => {
    begin();
    return useOffers(computer(connectedNow, id));
  };

  // The built-in providers show meanwhile, but `@` names no model the computer may not have.
  expect(mentionCatalog("a", render(false)).models).toEqual([]);
  await Promise.resolve();
  down = false;
  render(true);
  await vi.waitFor(() => expect(render(true).map((o) => o.id)).toEqual(["work"]));

  // Another computer never shows this one's list, even when its own can't be read.
  down = true;
  expect(render(true, "b").map((o) => o.id)).toEqual(["claude", "codex", "cursor"]);
});
