// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ParallaxBridge } from "../preload/bridge";
import type { GuestLink, GuestSuggestion } from "../protocol/generated/protocol";
import { readGuestLinks, useGuestLink, useToldGuestLinks } from "./guestLinks";
import { GuestSuggestions } from "./GuestSuggestions";
import { ShareWithGuest } from "./ShareWithGuest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLElement.prototype.showPopover = () => {};
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};

const thread = "thread-1";
const link: GuestLink = {
  id: "link-1",
  threadId: thread,
  createdAt: "2026-11-23T00:00:00Z",
  expiresAt: "2026-11-24T00:00:00Z",
};
// What plxd lists, whether its `hostedClient` is on, and what the bridge was asked.
let links: GuestLink[] = [];
let hostedClient = true;
/** Answers `guest/readFile`. */
let readFile = async (_params: { offset?: number }): Promise<object> => ({});
/** Holds `guest/list`'s answers back while set, and lets them go when called. */
let release: (() => void) | undefined;
const request = vi.fn(async (_host: string, method: string, params: { suggestion?: string }) => {
  if (method === "host/settings/get") return { result: { hostedClient }, logId: "log" };
  if (method === "guest/list" && release)
    await new Promise<void>((resolve) => {
      const before = release!;
      release = () => (before(), resolve());
    });
  if (method === "guest/readFile") return readFile(params as { offset?: number });
  if (method === "guest/revoke") links = [];
  if (method === "guest/send" || method === "guest/dismiss")
    links = links.map((each) => ({
      ...each,
      suggestions: each.suggestions?.filter((s) => s.id !== params.suggestion) ?? [],
    }));
  return { result: { links }, logId: "log" };
});
const shareWithGuest = vi.fn(async (_host: string, _thread: string, canSuggest: boolean) => {
  const made = { ...link, ...(canSuggest && { canSuggest }) };
  links = [made];
  return made;
});
const copyGuestLink = vi.fn(async () => true);
const forgetGuestLink = vi.fn(async () => {});

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  links = [];
  hostedClient = true;
  release = undefined;
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function render(node: React.ReactNode) {
  window.parallax = {
    request: request as unknown as ParallaxBridge["request"],
    shareWithGuest,
    copyGuestLink,
    forgetGuestLink,
  } as Partial<ParallaxBridge> as ParallaxBridge;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(node));
  await act(async () => {});
}
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = async (element: Element) => {
  await act(async () => (element as HTMLElement).click());
  await act(async () => {});
};
const lists = () => request.mock.calls.filter(([, method]) => method === "guest/list").length;

test("sharing says what a guest sees, makes a link with suggestions on, copies it once, and stops", async () => {
  // Each test uses its own host, since a host's links are kept between renders.
  await render(<ShareWithGuest hostId="share" runId={thread} onClose={() => {}} />);
  const said = () => document.querySelector("dialog")!.textContent;
  expect(said()).toContain(
    "A guest sees everything in this thread's transcript, including what the agent read or printed.",
  );
  const suggest = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(suggest.closest("label")?.textContent).toBe("Guest can suggest messages");
  expect(suggest.checked).toBe(true);
  // Cancel has the focus, not Create link.
  expect(document.activeElement).toBe(button("Cancel"));

  await click(button("Create link"));
  expect(shareWithGuest).toHaveBeenCalledWith("share", thread, true);
  expect(said()).toContain("Expires");
  expect(said()).toContain("OpenedNot yet");
  expect(said()).toContain("Copy the link now.");

  // Copy link asks main to copy it. The window never holds the link itself.
  await click(button("Copy link"));
  expect(copyGuestLink).toHaveBeenCalledWith(link.id);
  expect(button("Copied").disabled).toBe(true);
  expect(said()).toContain("To get one again, stop sharing and create a new one.");

  await click(button("Stop sharing"));
  expect(request).toHaveBeenCalledWith("share", "guest/revoke", { link: link.id });
  expect(button("Create link")).toBeDefined();
});

test("with the choice turned off, the link only reads", async () => {
  await render(<ShareWithGuest hostId="reads" runId={thread} onClose={() => {}} />);
  await click(document.querySelector('input[type="checkbox"]')!);
  await click(button("Create link"));
  expect(shareWithGuest).toHaveBeenCalledWith("reads", thread, false);
});

test("nothing is offered until plxd lists the links, and a live link keeps the focus off Stop sharing", async () => {
  links = [{ ...link, boundAt: "2026-11-23T01:30:00Z", canSuggest: true }];
  release = () => {};
  await render(<ShareWithGuest hostId="opened" runId={thread} onClose={() => {}} />);
  // A new link would end the live one, so there's no Create link while it isn't known.
  expect(button("Create link")).toBeUndefined();
  expect(button("Stop sharing")).toBeUndefined();
  const answer = release;
  release = undefined;
  await act(async () => answer());
  await act(async () => {});

  const said = document.querySelector("dialog")!.textContent;
  const opened = new Date("2026-11-23T01:30:00Z").toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  expect(said).toContain(`Opened${opened}`);
  expect(said).toContain("Guest can suggest messages");
  // This window didn't make the link, so there's nothing to copy, and Enter only closes.
  expect(button("Copy link")).toBeUndefined();
  expect(button("Create link")).toBeUndefined();
  expect(document.activeElement).toBe(button("Done"));
  expect(request).not.toHaveBeenCalledWith("opened", "guest/revoke", expect.anything());
});

test("a link made elsewhere since the last read is shown, not replaced", async () => {
  await render(<ShareWithGuest hostId="raced" runId={thread} onClose={() => {}} />);
  links = [link];
  await click(button("Create link"));
  expect(shareWithGuest).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "This thread is already shared. Stop sharing to create a new link.",
  );
  expect(button("Stop sharing")).toBeDefined();
});

test("with Parallax on the web off, the dialog says why and Create link is off", async () => {
  hostedClient = false;
  await render(<ShareWithGuest hostId="off" runId={thread} onClose={() => {}} />);
  expect(document.querySelector("dialog")!.textContent).toContain(
    "Parallax on the web is off on this thread's computer.",
  );
  expect(button("Create link").disabled).toBe(true);
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
});

test("closing a dialog with an uncopied link forgets its secret", async () => {
  await render(<ShareWithGuest hostId="closed" runId={thread} onClose={() => {}} />);
  await click(button("Create link"));
  act(() => root?.unmount());
  root = undefined;
  expect(forgetGuestLink).toHaveBeenLastCalledWith(link.id);
});

test("a thread's links are still read on the timer after it renders again", async () => {
  vi.useFakeTimers();
  let again = () => {};
  function Thread() {
    const [, setCount] = useState(0);
    again = () => setCount((n) => n + 1);
    return <p>{useGuestLink("timer", thread, true)?.id ?? "none"}</p>;
  }
  await render(<Thread />);
  expect(lists()).toBe(1);
  // A render with nothing changed, as a transcript's every event makes.
  await act(async () => again());
  await act(async () => again());
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(lists()).toBe(2);
  // A link made on another device shows, and is then read more often.
  links = [link];
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(document.body.textContent).toBe(link.id);
  await act(async () => again());
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(lists()).toBe(4);
  // Nothing reads once it's gone.
  act(() => root?.unmount());
  root = undefined;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(lists()).toBe(4);
});

test("a plxd that says when its links change is read once, with no timer", async () => {
  vi.useFakeTimers();
  function Thread() {
    useToldGuestLinks("told", true);
    return <p>{useGuestLink("told", thread, true)?.id ?? "none"}</p>;
  }
  await render(<Thread />);
  const before = lists();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(lists()).toBe(before);
  // `useThreads` reads them again on `guest.changed`.
  links = [link];
  await act(async () => readGuestLinks("told"));
  expect(document.body.textContent).toBe(link.id);
});

test("a read that fails is tried again with nothing on screen reading the links", async () => {
  vi.useFakeTimers();
  function Sidebar() {
    return <p>{useToldGuestLinks("away", true).links[0]?.id ?? "none"}</p>;
  }
  request.mockResolvedValueOnce({ error: { message: "busy" } } as never);
  await render(<Sidebar />);
  links = [link];
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(document.body.textContent).toBe(link.id);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(lists()).toBe(2);
});

test("a message with files can be sent only once they were read, and says how many were seen", async () => {
  const waiting = {
    ...link,
    canSuggest: true,
    suggestions: [
      {
        id: "t3",
        text: "The log",
        at: "2026-11-23T01:00:00Z",
        files: [{ name: "a.log", size: 4 }],
      },
    ],
  };
  links = [waiting];
  let answer = (_answer: object) => {};
  readFile = () => new Promise((resolve) => (answer = resolve));
  await render(<GuestSuggestions hostId="files" link={waiting} />);
  const send = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Send"]')!;
  const card = () => document.querySelector<HTMLButtonElement>('button[aria-label="Open a.log"]')!;
  expect([send().disabled, card().disabled]).toEqual([true, true]);

  // A read that failed says so, and Send waits for one that works.
  await act(async () => answer({ error: { message: "gone" } }));
  expect(document.querySelector('[role="alert"]')!.textContent).toContain(
    "Couldn't load its files.",
  );
  expect(send().disabled).toBe(true);
  await click(button("Try again"));
  // plxd answers in pieces.
  await act(async () => answer({ result: { data: btoa("<b"), size: 4 } }));
  expect(request).toHaveBeenLastCalledWith("files", "guest/readFile", {
    link: link.id,
    suggestion: "t3",
    file: 0,
    offset: 2,
  });
  await act(async () => answer({ result: { data: btoa("r>"), size: 4 } }));
  await act(async () => {});
  expect([send().disabled, card().disabled]).toEqual([false, false]);
  // Its text shows as text.
  expect(card().textContent).toContain("<br>");

  await click(send());
  expect(request).toHaveBeenLastCalledWith("files", "guest/send", {
    link: link.id,
    suggestion: "t3",
    files: 1,
  });
});

test("a guest's messages show whole, and Send or Dismiss answers each", async () => {
  const waiting = {
    ...link,
    canSuggest: true,
    suggestions: [
      { id: "t1", text: "Also check the\nWindows build", at: "2026-11-23T01:00:00Z" },
      { id: "t2", text: "Thanks!", at: "2026-11-23T01:01:00Z" },
    ],
  };
  links = [waiting];
  await render(<GuestSuggestions hostId="strip" link={waiting} />);
  const rows = () => [...document.querySelectorAll("li")];
  expect(rows().map((row) => row.textContent)).toEqual([
    "Also check the\nWindows build",
    "Thanks!",
  ]);

  await click(rows()[0]!.querySelector('button[aria-label="Send"]')!);
  expect(request).toHaveBeenLastCalledWith("strip", "guest/send", {
    link: link.id,
    suggestion: "t1",
  });
  await click(rows()[1]!.querySelector('button[aria-label="Dismiss"]')!);
  expect(request).toHaveBeenLastCalledWith("strip", "guest/dismiss", {
    link: link.id,
    suggestion: "t2",
  });
});

test("while a message goes on below, the list says so, and a click scrolls on", async () => {
  let seen = (_entries: { isIntersecting: boolean }[]) => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(told: typeof seen) {
        seen = told;
      }
      observe() {}
      disconnect() {}
    },
  );
  const long = { id: "t1", text: "Read this\n".repeat(99), at: "2026-11-23T01:00:00Z" };
  await render(<GuestSuggestions hostId="long" link={{ ...link, suggestions: [long] }} />);
  expect(button("Show more")).toBeUndefined();
  await act(async () => seen([{ isIntersecting: false }]));
  const scrollBy = vi.spyOn(HTMLElement.prototype, "scrollBy").mockReturnValue();
  await click(button("Show more"));
  expect(scrollBy).toHaveBeenCalledOnce();
  await act(async () => seen([{ isIntersecting: true }]));
  expect(button("Show more")).toBeUndefined();

  // Once it's answered, the next one shows from its start.
  const show = (suggestions: GuestSuggestion[]) =>
    act(async () =>
      root!.render(<GuestSuggestions hostId="long" link={{ ...link, suggestions }} />),
    );
  const box = document.querySelector("ol")!.parentElement!;
  box.scrollTop = 500;
  await show([long, { ...long, id: "t2" }]);
  expect(box.scrollTop).toBe(500);
  // Also when another came in the same update.
  await show([
    { ...long, id: "t2" },
    { ...long, id: "t3" },
  ]);
  expect(box.scrollTop).toBe(0);
  vi.unstubAllGlobals();
});
