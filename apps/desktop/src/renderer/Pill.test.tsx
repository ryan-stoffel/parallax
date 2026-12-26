// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { Pill, Pills } from "./Pill";
import { SecretPill } from "./Secret";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// happy-dom has no popovers. As in a browser, one auto popover is open at a time, over any manual
// ones, and each says it opens or closes.
let shownPanels: HTMLElement[] = [];
const toggle = (el: HTMLElement, newState: "open" | "closed") =>
  el.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState }));
const auto = (el: HTMLElement) => el.getAttribute("popover") !== "manual";
const isOpen = (el: HTMLElement) => el.isConnected && shownPanels.includes(el);
const openPanels = () => shownPanels.filter((el) => el.isConnected);
let root: Root | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  HTMLElement.prototype.showPopover = function (this: HTMLElement) {
    toggle(this, "open");
    if (auto(this)) for (const el of shownPanels.filter(auto)) el.hidePopover();
    shownPanels.push(this);
  };
  HTMLElement.prototype.hidePopover = function (this: HTMLElement) {
    toggle(this, "closed");
    shownPanels = shownPanels.filter((el) => el !== this);
  };
  HTMLElement.prototype.checkVisibility = function (this: HTMLElement) {
    return !this.closest("[hidden]");
  };
  const queryAll = document.querySelectorAll.bind(document);
  vi.spyOn(document, "querySelectorAll").mockImplementation((selector: string) =>
    selector.includes(":popover-open")
      ? ([
          ...queryAll("dialog[open]"),
          ...openPanels().filter(auto),
        ] as unknown as NodeListOf<Element>)
      : queryAll(selector),
  );
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  shownPanels = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});
/** Long enough for a request that waits to look again. */
const later = () => act(async () => vi.advanceTimersByTime(200));

const render = async (node: ReactNode) => {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(node));
};
const pill = (name: string) =>
  document.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
const button = (name: string) => pill(name).querySelector<HTMLButtonElement>(".pill-body")!;
const panel = (name: string) => pill(name).querySelector<HTMLElement>("[popover]")!;
// The button's `popovertarget` is the browser's to follow.
const press = (name: string) =>
  act(async () => {
    const target = document.getElementById(button(name).getAttribute("popovertarget")!)!;
    if (isOpen(target)) target.hidePopover();
    else target.showPopover();
  });

test("a pill opens its panel, says whether it's open, and shows its action beside it", async () => {
  await render(
    <Pills>
      <Pill
        name="Plan"
        label={(shown) => (shown ? "Plan" : "Write the tests")}
        detail="1 of 4"
        action={<button type="button">Stop</button>}
        panel="Steps"
      />
      <Pill name="Goal" label="Ship it" />
    </Pills>,
  );
  expect(openPanels()).toEqual([]);
  expect(button("Plan").textContent).toBe("Write the tests1 of 4");
  expect(button("Plan").getAttribute("aria-expanded")).toBe("false");
  expect(button("Plan").contains(pill("Plan").querySelector("button:not(.pill-body)"))).toBe(false);
  await press("Plan");
  expect(openPanels()).toEqual([panel("Plan")]);
  expect(button("Plan").getAttribute("aria-expanded")).toBe("true");
  expect(button("Plan").textContent).toBe("Plan1 of 4");
  // One with nothing more to show isn't a button.
  expect(pill("Goal").querySelector("button, [popover]")).toBeNull();
});

test("Esc closes an open panel before the page sees it, wherever focus is", async () => {
  await render(
    <Pills>
      <Pill name="Plan" label="Plan" panel={<input aria-label="Note" />} />
    </Pills>,
  );
  const seen = vi.fn();
  document.body.addEventListener("keydown", seen);
  const esc = (from: Element) =>
    act(async () => {
      from.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  await press("Plan");
  await esc(document.body);
  expect(openPanels()).toEqual([]);
  expect(seen).not.toHaveBeenCalled();
  await press("Plan");
  await esc(document.querySelector('[aria-label="Note"]')!);
  expect(openPanels()).toEqual([]);
  // Closed, Esc is the page's again.
  await esc(document.body);
  expect(seen).toHaveBeenCalled();
  document.body.removeEventListener("keydown", seen);
});

test("what needs an answer opens as it arrives, or once the menu, dialog, or panel in its way closes", async () => {
  const question = <Pill key="q" name="Question" label="Waiting" panel="Which?" needsAnswer />;
  const plan = <Pill key="p" name="Plan" label="Plan" panel="Steps" />;
  await render(<Pills>{[plan]}</Pills>);
  await render(<Pills>{[question, plan]}</Pills>);
  expect(openPanels()).toEqual([panel("Question")]);
  // One panel at a time in a row.
  await press("Plan");
  expect(openPanels()).toEqual([panel("Plan")]);
  await press("Question");
  expect(openPanels()).toEqual([panel("Question")]);

  await render(<Pills>{[plan]}</Pills>);
  await press("Plan");
  await render(<Pills>{[question, plan]}</Pills>);
  await later();
  expect(openPanels()).toEqual([panel("Plan")]);
  await press("Plan");
  await later();
  expect(openPanels()).toEqual([panel("Question")]);

  await render(<Pills>{[]}</Pills>);
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  await render(<Pills>{[question]}</Pills>);
  await later();
  expect(openPanels()).toEqual([]);
  // Gone with no event of its own, as one React unmounts goes.
  dialog.remove();
  await later();
  expect(openPanels()).toEqual([panel("Question")]);
});

test("each tile opens its own request, Esc closes the focused tile's, and one out of sight waits", async () => {
  const tile = (name: string, { focused = false, hidden = false } = {}) => (
    <section data-pane="" data-focused={focused ? "" : undefined} hidden={hidden}>
      <Pills>
        <Pill name={name} label={name} panel={name} needsAnswer />
      </Pills>
    </section>
  );
  const tiles = (hidden: boolean) => (
    <>
      {tile("Left", { hidden })}
      {tile("Right", { focused: true })}
    </>
  );
  await render(tiles(true));
  await later();
  expect(openPanels()).toEqual([panel("Right")]);
  await render(tiles(false));
  await later();
  expect(openPanels()).toEqual([panel("Right"), panel("Left")]);
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(openPanels()).toEqual([panel("Left")]);
});

test("each time it opens, a request ignores a pointer's clicks until it's seen; a key's go at once", async () => {
  const pressed = vi.fn();
  await render(
    <Pills>
      <Pill
        name="Secret"
        label="Secret"
        panel={<button type="button" aria-label="Decline" onClick={pressed} />}
        needsAnswer
      />
    </Pills>,
  );
  const decline = panel("Secret").querySelector("button")!;
  const now = vi.spyOn(performance, "now");
  const mouse = (type: string, timeStamp: number, detail: number) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, detail });
    Object.defineProperty(e, "timeStamp", { value: timeStamp });
    decline.dispatchEvent(e);
  };
  /** Presses and lets go, as the `detail`th click of a run of them. A key's (0) has no press. */
  const click = (timeStamp: number, detail = 1) =>
    act(async () => {
      if (detail) mouse("mousedown", timeStamp, detail);
      mouse("click", timeStamp, detail);
    });
  const move = (on: Element, x: number) =>
    act(async () => {
      on.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, buttons: 0, clientX: x, clientY: 0 }),
      );
    });
  const reopen = async (at: number) => {
    await press("Secret");
    now.mockReturnValue(at);
    await press("Secret");
  };
  await move(document.body, 100);
  await reopen(1_000);
  // Over the pill isn't over the panel.
  await move(button("Secret"), 200);
  await click(2_000);
  expect(pressed).not.toHaveBeenCalled();
  await move(decline, 100);
  await click(1_499);
  expect(pressed).not.toHaveBeenCalled();
  await click(1_500);
  expect(pressed).toHaveBeenCalledTimes(1);

  // Opened again, it hasn't been seen. A hand's drift isn't a move to it, however it adds up.
  await reopen(5_000);
  await move(decline, 101);
  await move(decline, 102);
  await click(9_000);
  expect(pressed).toHaveBeenCalledTimes(1);
  // The rest of a double-click whose first went to what was there before, however late it is.
  await reopen(7_000);
  await move(decline, 120);
  await click(9_000, 2);
  await click(9_100, 3);
  expect(pressed).toHaveBeenCalledTimes(1);
  // Nor the end of a press that began before it opened.
  await act(async () => mouse("click", 9_200, 1));
  expect(pressed).toHaveBeenCalledTimes(1);
  await click(10_000);
  expect(pressed).toHaveBeenCalledTimes(2);

  await reopen(20_000);
  await click(20_001, 0);
  expect(pressed).toHaveBeenCalledTimes(3);
});

test("a pill that goes with its panel open doesn't keep the requests after it shut", async () => {
  const plan = <Pill key="p" name="Plan" label="Plan" panel="Steps" />;
  const bare = <Pill key="p" name="Plan" label="Plan" />;
  const question = <Pill key="q" name="Question" label="Waiting" panel="Which?" needsAnswer />;
  // It goes, and then a request comes.
  await render(<Pills>{[plan]}</Pills>);
  await press("Plan");
  await render(<Pills>{[]}</Pills>);
  await render(<Pills>{[question]}</Pills>);
  await later();
  expect(openPanels()).toEqual([panel("Question")]);
  // It goes with one waiting behind it.
  await render(<Pills>{[]}</Pills>);
  await render(<Pills>{[plan]}</Pills>);
  await press("Plan");
  await render(<Pills>{[question, plan]}</Pills>);
  await later();
  expect(openPanels()).toEqual([panel("Plan")]);
  await render(<Pills>{[question]}</Pills>);
  expect(openPanels()).toEqual([panel("Question")]);
  // Only its panel goes.
  await render(<Pills>{[]}</Pills>);
  await render(<Pills>{[plan]}</Pills>);
  await press("Plan");
  await render(<Pills>{[bare]}</Pills>);
  await render(<Pills>{[question, bare]}</Pills>);
  await later();
  expect(openPanels()).toEqual([panel("Question")]);
});

test("once the open one is answered, the next that waits opens, unless the user closed it", async () => {
  const waiting = (names: string[]) => (
    <Pills>
      {names.map((name) => (
        <Pill key={name} name={name} label={name} panel={name} needsAnswer />
      ))}
    </Pills>
  );
  await render(waiting(["Question", "Approval", "Secret"]));
  expect(openPanels()).toEqual([panel("Question")]);
  await render(waiting(["Approval", "Secret"]));
  expect(openPanels()).toEqual([panel("Approval")]);
  await render(waiting(["Secret"]));
  expect(openPanels()).toEqual([panel("Secret")]);

  // Closed by hand, it stays closed as another comes and goes.
  await press("Secret");
  await render(waiting(["Secret", "Question"]));
  expect(openPanels()).toEqual([panel("Question")]);
  await render(waiting(["Secret"]));
  expect(openPanels()).toEqual([]);
});

test("a secret half typed is still there after its panel closes and opens again", async () => {
  await render(
    <Pills>
      <SecretPill
        hostId="h1"
        runId="r1"
        secret={{
          kind: "secret",
          key: "k1",
          request: { requestId: "s1", label: "Webhook secret", reason: "To check signatures." },
        }}
      />
    </Pills>,
  );
  expect(openPanels()).toEqual([panel("Secret")]);
  const field = panel("Secret").querySelector("input")!;
  field.value = "half";
  await press("Secret");
  expect(openPanels()).toEqual([]);
  await press("Secret");
  expect(openPanels()).toEqual([panel("Secret")]);
  expect(panel("Secret").querySelector("input")).toBe(field);
  expect(field.value).toBe("half");
});
