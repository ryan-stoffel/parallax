// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { Pill, Pills } from "./Pill";
import { SecretPill } from "./Secret";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// happy-dom has no popovers. As in a browser, one auto popover is open at a time, and each says it
// opens or closes.
let open: HTMLElement | undefined;
const toggle = (el: HTMLElement, newState: "open" | "closed") =>
  el.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState }));
const isOpen = () => (open?.isConnected ? open : null);
const show = (el: HTMLElement) => {
  isOpen()?.hidePopover();
  open = el;
  toggle(el, "open");
};
let root: Root | undefined;
beforeEach(() => {
  HTMLElement.prototype.showPopover = function (this: HTMLElement) {
    show(this);
  };
  HTMLElement.prototype.hidePopover = function (this: HTMLElement) {
    if (open === this) open = undefined;
    toggle(this, "closed");
  };
  const query = document.querySelector.bind(document);
  vi.spyOn(document, "querySelector").mockImplementation((selector: string) =>
    selector.includes(":popover-open") ? (query("dialog[open]") ?? isOpen()) : query(selector),
  );
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  open = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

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
    if (open === target) target.hidePopover();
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
  expect(open).toBeUndefined();
  expect(button("Plan").textContent).toBe("Write the tests1 of 4");
  expect(button("Plan").getAttribute("aria-expanded")).toBe("false");
  expect(button("Plan").contains(pill("Plan").querySelector("button:not(.pill-body)"))).toBe(false);
  await press("Plan");
  expect(open).toBe(panel("Plan"));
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
  panel("Plan").checkVisibility = () => true;
  await press("Plan");
  await esc(document.body);
  expect(open).toBeUndefined();
  expect(seen).not.toHaveBeenCalled();
  await press("Plan");
  await esc(document.querySelector('[aria-label="Note"]')!);
  expect(open).toBeUndefined();
  // Closed, Esc is the page's again.
  await esc(document.body);
  expect(seen).toHaveBeenCalled();
  document.body.removeEventListener("keydown", seen);
});

test("what needs an answer opens as it arrives, but not over a dialog or another open panel", async () => {
  const question = <Pill key="q" name="Question" label="Waiting" panel="Which?" needsAnswer />;
  const plan = <Pill key="p" name="Plan" label="Plan" panel="Steps" />;
  await render(<Pills>{[plan]}</Pills>);
  await render(<Pills>{[question, plan]}</Pills>);
  expect(open).toBe(panel("Question"));

  await render(<Pills>{[plan]}</Pills>);
  await press("Plan");
  await render(<Pills>{[question, plan]}</Pills>);
  expect(open).toBe(panel("Plan"));

  await render(<Pills>{[]}</Pills>);
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  await render(<Pills>{[question]}</Pills>);
  expect(open?.isConnected ?? false).toBe(false);
  // Its pill still opens it.
  dialog.remove();
  await press("Question");
  expect(open).toBe(panel("Question"));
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
  expect(open).toBe(panel("Question"));
  await render(waiting(["Approval", "Secret"]));
  expect(open).toBe(panel("Approval"));
  await render(waiting(["Secret"]));
  expect(open).toBe(panel("Secret"));

  // Closed by hand, it stays closed as another comes and goes.
  await press("Secret");
  await render(waiting(["Secret", "Question"]));
  expect(open).toBe(panel("Question"));
  await render(waiting(["Secret"]));
  expect(isOpen()).toBeNull();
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
  expect(open).toBe(panel("Secret"));
  const field = panel("Secret").querySelector("input")!;
  field.value = "half";
  await press("Secret");
  expect(open).toBeUndefined();
  await press("Secret");
  expect(open).toBe(panel("Secret"));
  expect(panel("Secret").querySelector("input")).toBe(field);
  expect(field.value).toBe("half");
});
