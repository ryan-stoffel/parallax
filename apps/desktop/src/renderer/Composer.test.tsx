// @vitest-environment happy-dom
import { closeHistory } from "@tiptap/pm/history";
import { isMacOS, type TiptapEditorHTMLElement } from "@tiptap/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vite-plus/test";

import type { ConnectionState, ParallaxBridge } from "../preload/bridge";
import type {
  AgentRun,
  PromptImage,
  ProviderInfo,
  PullRequest,
} from "../protocol/generated/protocol";
import { Composer, type ComposerProps } from "./Composer";
import type { ImageCaps } from "./images";
import { PullRequestsContext } from "./Mention";
import { Notifications } from "./notifications";
import {
  behaviorDefaults,
  chatDefaults,
  newThreadDefaults,
  newThreadPrefs,
  setBehaviorPrefs,
  setChatPrefs,
} from "./prefs";
import { loadProviders } from "./providers";
import type { PullRequests } from "./PullRequests";
import type { AttachThreads } from "./threadContext";
import { dragThread } from "./threadDrag";
import { emptyThreads } from "./threads";

vi.mock("./voiceEngine", () => ({
  loadVoiceEngine: () => new Promise(() => {}),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers. The model menu's items are in the DOM either way.
HTMLElement.prototype.hidePopover = () => {};
HTMLElement.prototype.showPopover = () => {};
// The notifications, outside the body, which a test's unmount clears.
const notices = document.documentElement.appendChild(document.createElement("div"));
createRoot(notices).render(<Notifications />);
// happy-dom decodes no images. Every image is small enough to send as it is.
vi.stubGlobal("createImageBitmap", async () => ({ width: 64, height: 48, close() {} }));
// The composer's image reads, so a test can wait for them: happy-dom reads a file on two chained
// timers, which a fixed wait races when the event loop stalls (PLX-277).
const reads = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock(import("./images"), async (importOriginal) => {
  const images = await importOriginal();
  return {
    ...images,
    readImage: (...args) => {
      const read = images.readImage(...args);
      reads.push(read);
      return read;
    },
  };
});

let unmount = () => {};
afterEach(() => {
  // Notifications outlive a render, so close this test's.
  for (const close of notices.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]'))
    act(() => close.click());
  act(() => unmount());
  // Each test's sends count from 0, so none reaches the support ask's bridge call.
  localStorage.removeItem("parallax.promptsBeforeSupportAsk");
  newThreadPrefs.set(newThreadDefaults);
  setBehaviorPrefs(behaviorDefaults);
  setChatPrefs(chatDefaults);
  vi.useRealTimers();
});

// plxd's caps (PLX-191).
const caps: ImageCaps = { maxImages: 10, maxImageBytes: 5_242_880, maxTotalBytes: 6_291_456 };

function render(
  onSend: (text: string) => Promise<string | undefined>,
  // null: a plxd that takes no images.
  imageCaps: ImageCaps | null = caps,
  props: Partial<ComposerProps> = {},
  pullRequests?: PullRequests,
) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root.render(
      <PullRequestsContext value={pullRequests}>
        <Composer onSend={onSend} imageCaps={imageCaps ?? undefined} {...props} />
      </PullRequestsContext>,
    ),
  );
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  const box = document.querySelector<TiptapEditorHTMLElement>(
    '[role="textbox"][aria-label="Message"]',
  )!;
  // Types as a keyboard does, a character at a time through the editor's input handling (where
  // its Markdown shortcuts live). Tiptap keeps the editor on its element for tests.
  const type = (text: string) =>
    act(() => {
      const { view } = box.editor!;
      for (const char of text) {
        const { from, to } = view.state.selection;
        const insert = () => view.state.tr.insertText(char, from, to);
        if (!view.someProp("handleTextInput", (f) => f(view, from, to, char, insert)))
          view.dispatch(insert());
      }
    });
  const press = (key: string, init: KeyboardEventInit = {}) =>
    act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
    });
  // Pastes a clipboard with these files, and text of these types, then waits for the files to
  // be read.
  const paste = async (files: File[], text: Record<string, string> = {}) => {
    const data = new DataTransfer();
    for (const [format, value] of Object.entries(text)) data.setData(format, value);
    for (const file of files) data.items.add(file);
    act(() => {
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await read();
  };
  // Renders it again with `more` over its props, as a screen does when they change.
  const rerender = (more: Partial<ComposerProps>) =>
    act(() =>
      root.render(
        <PullRequestsContext value={pullRequests}>
          <Composer onSend={onSend} imageCaps={imageCaps ?? undefined} {...props} {...more} />
        </PullRequestsContext>,
      ),
    );
  return { box, type, press, paste, rerender };
}

// Waits for the added files to be read and shown.
const read = () => act(() => Promise.all(reads.splice(0)));

// A 1×1 PNG, and what's sent for it.
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pngFile = (name = "image.png") =>
  new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], name, { type: "image/png" });
const sentPng: PromptImage = { mediaType: "image/png", data: png };
const thumbnails = () =>
  [...document.querySelectorAll(".composer-shell fieldset img")].map((img) =>
    img.getAttribute("alt"),
  );
/** The text's chips, as they read. */
const chipsIn = (box: Element) =>
  [...box.querySelectorAll("[data-node-view-wrapper]")].map((c) => c.textContent);

test("Markdown formats as you type and is sent as Markdown, with the text as typed", async () => {
  const onSend = vi.fn(async () => undefined);
  const { box, type, press } = render(onSend);
  type("Two things:");
  await press("Enter", { shiftKey: true });
  type("- ");
  type("first");
  await press("Enter", { shiftKey: true });
  type("second");
  // Shift+Enter on an empty item leaves the list.
  await press("Enter", { shiftKey: true });
  await press("Enter", { shiftKey: true });
  type("rename foo_bar in <div>, **all** of it");
  await press("Enter", { shiftKey: true });
  type("thanks");

  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(
    "Two things:\n\n- first\n- second\n\nrename foo_bar in <div>, **all** of it\nthanks",
    {},
    [],
    [],
  );
  expect(box.textContent).toBe("");
});

test("with Rich text composer off, Markdown shows as typed and is sent the same (PLX-1519)", async () => {
  setChatPrefs({ richComposer: false });
  const onSend = vi.fn(async () => undefined);
  const { box, type, press } = render(onSend);
  type("- first, **all** of it");
  await press("Enter", { shiftKey: true });
  type("```");
  await press("Enter", { shiftKey: true });
  type("# not a heading");
  expect(box.querySelector("ul, strong, pre, h1")).toBeNull();
  expect([...box.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
    "- first, **all** of it",
    "```",
    "# not a heading",
  ]);

  await press("Enter");
  expect(onSend).toHaveBeenCalledWith("- first, **all** of it\n```\n# not a heading", {}, [], []);
});

test("with Rich text composer off, pasted Markdown and copied HTML go in as plain text (PLX-1519)", async () => {
  setChatPrefs({ richComposer: false });
  const { box, paste } = render(vi.fn(async () => undefined));
  const formatted = "<p><strong>bold</strong> text</p><ul><li>item</li></ul>";
  await paste([], { "text/plain": "**bold**\n- item" });
  expect(box.innerHTML).toBe("<p>**bold**</p><p>- item</p>");

  // A web page's copy is its text, with or without plain text beside its HTML.
  act(() => void box.editor!.commands.clearContent());
  await paste([], { "text/plain": "bold text\nitem", "text/html": formatted });
  expect(box.innerHTML).toBe("<p>bold text</p><p>item</p>");
  act(() => void box.editor!.commands.clearContent());
  await paste([], { "text/html": formatted });
  expect(box.innerHTML).toBe("<p>bold text</p><p>item</p>");
});

test("with Rich text composer off, the formatting shortcuts do nothing (PLX-1519)", async () => {
  const { box, type, press } = render(vi.fn(async () => undefined));
  const mod = isMacOS() ? { metaKey: true } : { ctrlKey: true };
  // On, as it starts: Mod+B makes what's typed next bold.
  await press("b", mod);
  type("bold");
  expect(box.innerHTML).toBe("<p><strong>bold</strong></p>");

  act(() => void box.editor!.commands.clearContent());
  setChatPrefs({ richComposer: false });
  await press("b", mod);
  // Shift+8 types "*", so the list's shortcut is read by the key's place.
  await press("*", { ...mod, shiftKey: true, code: "Digit8" });
  type("plain");
  expect(box.innerHTML).toBe("<p>plain</p>");

  // Windows reports AltGr as Ctrl+Alt. AltGr+2 types "@" on a Spanish keyboard, so it isn't the
  // heading's shortcut, which Ctrl+Alt+1 still is.
  Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "platform"));
  const swallowed = (key: string, code: string) => {
    const event = new KeyboardEvent("keydown", {
      key,
      code,
      ctrlKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void box.dispatchEvent(event));
    return event.defaultPrevented;
  };
  expect(swallowed("@", "Digit2")).toBe(false);
  type("@");
  expect(swallowed("1", "Digit1")).toBe(true);
  expect(box.innerHTML).toBe("<p>plain@</p>");
});

test("dragging files over the box marks it, until they leave", () => {
  const { box } = render(async () => undefined, caps, { tab: "macbook" });
  const shell = box.closest<HTMLElement>(".composer-shell")!;
  const line = document.querySelector(".composer-settings")!;
  const drag = (type: string) =>
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      dataTransfer: { types: ["Files"] },
      relatedTarget: null,
    });
  act(() => void shell.dispatchEvent(drag("dragover")));
  expect(shell.className).toContain("border-ring");
  act(() => void shell.dispatchEvent(drag("dragleave")));
  expect(shell.className).not.toContain("border-ring");
  // The line under it takes them too.
  act(() => void line.dispatchEvent(drag("dragover")));
  expect(shell.className).toContain("border-ring");
  act(() => void line.dispatchEvent(drag("dragleave")));
  expect(shell.className).not.toContain("border-ring");
});

test("the box holds only the text and its actions, and the line under it says where and on what", () => {
  const { box } = render(async () => undefined, caps, {
    backend: "claude",
    started: { model: "claude-opus-5-5", effort: "xhigh", permission: "plan" },
    tab: <span>macbook</span>,
    top: <button aria-label="Plan" />,
  });
  const shell = box.closest<HTMLElement>(".composer-shell")!;
  const line = document.querySelector<HTMLElement>(".composer-settings")!;
  expect(shell.contains(line)).toBe(false);
  expect(shell.querySelector(".composer-model, .composer-effort")).toBeNull();
  // Attach is before the text, and the rest after it.
  expect([...shell.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual([
    "Attach files",
    "Voice input",
    "Send",
  ]);
  expect(
    shell.querySelector(".composer-attach")!.compareDocumentPosition(box) & 4 /* following */,
  ).toBeTruthy();
  // Where it runs comes first, then the model and reasoning. The access is in the model's menu, and
  // its button's tooltip.
  expect(line.firstElementChild!.textContent).toBe("macbook");
  const buttons = [...line.querySelectorAll<HTMLElement>("button[popovertarget]")].filter(
    (b) => !b.closest("[popover]"),
  );
  expect(buttons.map((b) => b.textContent)).toEqual(["Opus 5.5", "Extra high"]);
  expect(buttons[0]!.title).toBe("Claude Opus 5.5 · Access: Plan");
  // What floats over the box is outside it.
  expect(shell.contains(document.querySelector('[aria-label="Plan"]'))).toBe(false);
});

test("recording takes the box and the line under it out of reach, but not what floats over the box", async () => {
  // Without motion, the pill takes its end state at once.
  document.documentElement.classList.add("reduce-motion");
  onTestFinished(() => document.documentElement.classList.remove("reduce-motion"));
  const { box } = render(async () => undefined, caps, {
    tab: "macbook",
    top: <button aria-label="Plan" />,
  });
  const parts = [".composer-shell", ".composer-settings"].map((part) =>
    document.querySelector<HTMLElement>(part)!,
  );
  await act(async () => box.focus());
  expect(parts.map((part) => part.inert)).toEqual([false, false]);
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Voice input"]')!.click());
  expect(parts.map((part) => part.inert)).toEqual([true, true]);
  expect(parts.every((part) => "voice" in part.dataset)).toBe(true);
  expect(
    document.querySelector('[aria-label="Plan"]')!.closest("[inert], [data-voice]"),
  ).toBeNull();
});

test("a footer search cannot implicitly send the draft, while Send still can", async () => {
  const onSend = vi.fn(async () => undefined);
  const { box, type } = render(onSend, caps, { tab: <input aria-label="Search refs" /> });
  type("Keep this draft");
  // A browser's default Enter in a search submits the form it's in, so the box must not be one.
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search refs"]')!;
  expect(search.form).toBeNull();
  expect(onSend).not.toHaveBeenCalled();
  expect(box.textContent).toBe("Keep this draft");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
  expect(onSend).toHaveBeenCalledWith("Keep this draft", {}, [], []);
});

test("cited agent text is sent as a quote and its comment, a paragraph apart from what's typed", async () => {
  const onSend = vi.fn(async () => undefined);
  const { box, type, press, rerender } = render(onSend);
  type("See this:");
  rerender({
    cite: { quote: "The tab reports itself as hidden.\n\nIt stays throttled.", comment: "Why?" },
  });
  await settle();
  expect(chipsIn(box)).toEqual(["The tab reports itself as hidden.\n\nIt stays throttled.Why?"]);
  type("Fix it");
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(
    "See this:\n\n> The tab reports itself as hidden.\n>\n> It stays throttled.\n\nWhy?\n\nFix it",
    expect.anything(),
    [],
    [],
  );
});

test("typed text that only looks like Markdown is sent as typed", async () => {
  const onSend = vi.fn(async () => undefined);
  const { type, press } = render(onSend);
  type("rename __init__ and _private_, then a * b * c");
  await press("Enter", { shiftKey: true });
  type("--- a/file.ts");
  await press("Enter", { shiftKey: true });
  type("[] is empty, and a ~~ b ~~ c");

  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(
    "rename __init__ and _private_, then a * b * c\n--- a/file.ts\n[] is empty, and a ~~ b ~~ c",
    {},
    [],
    [],
  );
});

test("a failed send puts the same text and images back, ahead of anything added meanwhile", async () => {
  let fail = (_error: string) => {};
  const onSend = vi.fn(
    (_text: string) => new Promise<string | undefined>((resolve) => (fail = resolve)),
  );
  const { box, type, press, paste } = render(onSend);
  type("- ");
  type("first");
  await paste([new File([Uint8Array.of(0x47, 0x49, 0x46)], "a.gif", { type: "image/gif" })]);
  await press("Enter");
  expect(thumbnails()).toEqual([]);
  type("more");
  await paste(Array.from({ length: 10 }, () => pngFile()));
  await act(async () => fail("plxd is busy"));
  // Still at most 10: the one sent, then the first nine added meanwhile. The tenth's place in the
  // text names nothing.
  expect(thumbnails()).toHaveLength(10);
  expect(chipsIn(box).at(-1)).toBe("Removed image");

  await press("Enter");
  const gif = { mediaType: "image/gif", data: "R0lG" };
  const names = Array.from({ length: 9 }, (_, i) => `[Image ${i + 2}] `).join("");
  expect(onSend).toHaveBeenLastCalledWith(
    // The tenth's place names nothing.
    `- first[Image 1] \n\nmore${names.trimEnd()}`,
    {},
    [gif, ...Array<PromptImage>(9).fill(sentPng)],
    [],
  );
});

test("a sent prompt counts toward the support ask, and a failed one doesn't (PLX-1233)", async () => {
  localStorage.clear();
  const onSend = vi.fn(async () => undefined as string | undefined);
  onSend.mockResolvedValueOnce("plxd is busy");
  const { type, press } = render(onSend);
  type("hello");
  await press("Enter");
  expect(localStorage.getItem("parallax.promptsBeforeSupportAsk")).toBeNull();
  await press("Enter");
  expect(localStorage.getItem("parallax.promptsBeforeSupportAsk")).toBe("1");
});

test("an image plxd can't take isn't added, past 10 images included", async () => {
  const { paste } = render(vi.fn(async () => undefined));
  await paste([new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })]);
  expect(thumbnails()).toEqual([]);
  await paste(Array.from({ length: 11 }, () => pngFile()));
  expect(thumbnails()).toHaveLength(10);
});

test("an image chip's X removes the image and its chip", async () => {
  const { box, paste } = render(vi.fn(async () => undefined));
  await paste([pngFile(), pngFile()]);
  expect(chipsIn(box)).toEqual(["Image 1", "Image 2"]);
  act(() => box.querySelector<HTMLButtonElement>('button[aria-label="Remove image 1"]')!.click());
  expect(thumbnails()).toEqual(["Image 1"]);
  expect(chipsIn(box)).toEqual(["Image 1"]);
});

test("a pasted image is a plain tag in the text, sent as [Image 1] (PLX-1903)", async () => {
  const onSend = vi.fn(async () => undefined);
  const { box, type, paste, press } = render(onSend);
  type("see ");
  await paste([pngFile()]);
  type("here");
  // No thumbnail or size: those are the tray's.
  const chip = box.querySelector('[data-chip="imageRef"]')!;
  expect(chip.textContent).toBe("Image 1");
  expect(chip.querySelector("img")).toBeNull();
  await press("Enter");
  expect(onSend.mock.calls[0]).toEqual(expect.arrayContaining(["see [Image 1] here", [sentPng]]));
});

test("an attachment or a second line puts the text over the actions until the box is empty (PLX-1903)", async () => {
  const { box, type, press, paste } = render(vi.fn(async () => undefined));
  const stacked = () => box.closest(".composer-shell")!.hasAttribute("data-stacked");
  const clear = () => act(() => void box.editor!.commands.clearContent(true));
  expect(stacked()).toBe(false);
  type("one line");
  expect(stacked()).toBe(false);

  await press("Enter", { shiftKey: true });
  type("two");
  expect(stacked()).toBe(true);
  // Back on one line, it stays, so it can't flicker.
  act(() => void box.editor!.commands.setContent("one line", { emitUpdate: true }));
  expect(stacked()).toBe(true);
  clear();
  expect(stacked()).toBe(false);

  await paste([pngFile()]);
  expect(stacked()).toBe(true);
  // With its text gone, the image alone keeps it.
  clear();
  expect(stacked()).toBe(true);
  act(() =>
    document
      .querySelector<HTMLButtonElement>('fieldset button[aria-label="Remove image 1"]')!
      .click(),
  );
  expect(stacked()).toBe(false);

  await paste([new File(["a,b"], "data.csv", { type: "text/csv" })]);
  expect(stacked()).toBe(true);
  // The editor is the one it started with throughout.
  expect(document.querySelector(".composer-input")).toBe(box);
});

test("with fileUploads, a file goes to the host and the message lists its path (PLX-779)", async () => {
  const upload = vi.fn(async (_host: string, _method: string, params: { name: string }) => ({
    logId: "log-1",
    result: { path: `/host/uploads/1/${params.name}` },
  }));
  window.parallax = {
    platform: "darwin",
    request: upload,
    // `hostId` also reads the host's catalog, which stays unknown here.
    onConnectionState: () => () => {},
    connectionState: () => new Promise(() => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const onSend = vi.fn(async () => undefined);
  const { paste, press } = render(onSend, caps, {
    hostId: "local",
    uploadBytes: { maxBytes: 6 },
  });
  await paste([
    new File(["%PDF-"], "paper.pdf", { type: "application/pdf" }),
    new File(["1234567"], "big.bin"),
  ]);
  // Over the host's cap, so it isn't added.
  expect(document.querySelector('[aria-label="Remove big.bin"]')).toBeNull();

  // A file alone is enough to send.
  await press("Enter");
  await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
  expect(upload).toHaveBeenCalledWith("local", "host/upload", {
    name: "paper.pdf",
    data: "JVBERi0=",
  });
  expect(onSend).toHaveBeenCalledWith("Attached files:\n- /host/uploads/1/paper.pdf", {}, [], []);
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="Remove paper.pdf"]')).toBeNull(),
  );
});

test("for a Claude Remote Control thread, images are refused and a text file goes inside the message (PLX-1140)", async () => {
  const request = vi.fn();
  window.parallax = {
    platform: "darwin",
    request,
    onConnectionState: () => () => {},
    connectionState: () => new Promise(() => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const onSend = vi.fn(async () => undefined);
  const { paste, type, press } = render(onSend, caps, {
    hostId: "local",
    uploadBytes: { maxBytes: 1024 },
    inlineFiles: true,
  });
  await paste([
    pngFile(),
    new File(["# Notes"], "notes.md", { type: "text/markdown" }),
    new File([new Uint8Array([0, 1, 2])], "data.bin"),
  ]);
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="Remove notes.md"]')).not.toBeNull(),
  );
  expect(thumbnails()).toEqual([]);
  expect(document.querySelector('[aria-label="Remove data.bin"]')).toBeNull();
  expect(notices.textContent).toContain("takes text only, so images can't be sent to it");

  type("Read this");
  await press("Enter");
  await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
  expect(onSend).toHaveBeenCalledWith("Read this\n\nnotes.md:\n```\n# Notes\n```", {}, [], []);
  // Nothing is saved on the host.
  expect(request).not.toHaveBeenCalledWith("local", "host/upload", expect.anything());
});

test("with fileChunks, a file goes in pieces, each answered before the next (PLX-835)", async () => {
  // Each piece waits to be answered, so the chip shows mid-upload.
  const answers: (() => void)[] = [];
  const upload = vi.fn(
    (_host: string, _method: string, params: { name: string; offset?: number; last?: boolean }) =>
      new Promise((resolve) =>
        answers.push(() =>
          resolve({ logId: "l", result: { path: `/up/u1/${params.name}`, uploadId: "u1" } }),
        ),
      ),
  );
  window.parallax = {
    platform: "darwin",
    request: upload,
    onConnectionState: () => () => {},
    connectionState: () => new Promise(() => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const onSend = vi.fn(async () => undefined);
  const { paste, press } = render(onSend, caps, {
    hostId: "local",
    uploadBytes: { maxBytes: 1024, chunkBytes: 2 },
  });
  await paste([new File(["%PDF-"], "paper.pdf", { type: "application/pdf" })]);
  await press("Enter");
  for (let i = 0; i < 3; i++) {
    await vi.waitFor(() => expect(answers).toHaveLength(i + 1));
    await act(async () => answers[i]!());
  }
  await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
  expect(onSend).toHaveBeenCalledWith("Attached files:\n- /up/u1/paper.pdf", {}, [], []);
  expect(upload.mock.calls.map(([, , p]) => [p.offset, p.last])).toEqual([
    [0, false],
    [2, false],
    [4, true],
  ]);
});

test("an image chip has no X while files upload: what's there is what's sent", async () => {
  // The upload never answers, so the message stays mid-upload.
  const upload = vi.fn(() => new Promise(() => {}));
  window.parallax = {
    platform: "darwin",
    request: upload,
    onConnectionState: () => () => {},
    connectionState: () => new Promise(() => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const { box, paste, press } = render(
    vi.fn(async () => undefined),
    caps,
    {
      hostId: "local",
      uploadBytes: { maxBytes: 1024 },
    },
  );
  await paste([pngFile()]);
  expect(box.querySelector('button[aria-label="Remove image 1"]')).not.toBeNull();
  await press("Enter");
  await vi.waitFor(() => expect(upload).toHaveBeenCalled());
  expect(box.querySelector('button[aria-label="Remove image 1"]')).toBeNull();
});

test("a piece that fails three times keeps the message unsent (PLX-835)", async () => {
  const upload = vi.fn(async (_host: string, _method: string, params: { offset?: number }) =>
    params.offset === 0
      ? { logId: "l", result: { path: "/up/u1/paper.pdf", uploadId: "u1" } }
      : { error: { code: -32603, message: "timed out" } },
  );
  window.parallax = {
    platform: "darwin",
    request: upload,
    onConnectionState: () => () => {},
    // A host that can't reconnect, so the retries go at once.
    connectionState: async () => ({ status: "failed", retrying: false }) as ConnectionState,
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const onSend = vi.fn(async () => undefined);
  const { paste, press } = render(onSend, caps, {
    hostId: "local",
    uploadBytes: { maxBytes: 1024, chunkBytes: 2 },
  });
  await paste([new File(["%PDF-"], "paper.pdf", { type: "application/pdf" })]);
  await press("Enter");
  // The first piece, then the second and its two retries.
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(4));
  expect(onSend).not.toHaveBeenCalled();
});

// plxd's lists for the `@` menu (PLX-359).
const request = vi.fn(async (_host: string, method: string, _params?: unknown) =>
  method === "thread/search"
    ? { logId: "log-1", result: { threads: [{ id: "t-flaky" }, { id: "t-docs" }] } }
    : { logId: "log-1", result: { files: ["README.md"], truncated: false } },
);
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};
// Each test gets its own run, so nothing the composer keeps per run carries over.
let runs = 0;
const withMenus = async (
  onSend: (text: string) => Promise<string | undefined>,
  props: Partial<ComposerProps> = {},
  pullRequests?: PullRequests,
) => {
  request.mockClear();
  window.parallax = {
    platform: "darwin",
    request,
    onConnectionState: () => () => {},
    connectionState: () => new Promise(() => {}),
  } as Partial<ParallaxBridge> as ParallaxBridge;
  const runId = `run-${++runs}`;
  const composer = render(
    onSend,
    caps,
    {
      backend: "claude",
      menus: { hostId: "local", runId },
      ...props,
    },
    pullRequests,
  );
  await settle();
  // Typing settles too, for the lists fetched on the first `/` or `@`.
  const type = async (text: string) => {
    composer.type(text);
    await settle();
  };
  return { ...composer, type, runId };
};

// The host's threads, for attaching (PLX-378): the open one, and three others on two providers.
const hostThreads = (self: string, max = 8): AttachThreads => {
  const thread = (id: string, lastPromptAt: string) => ({
    id,
    repo: "r",
    createdAt: lastPromptAt,
    lastPromptAt,
  });
  const run = (id: string, backend: string) => ({ id, backend }) as AgentRun;
  return {
    hostId: "local",
    state: {
      ...emptyThreads,
      threads: [
        thread("t-flaky", "2026-10-01T10:00:00Z"),
        thread("t-docs", "2026-10-03T10:00:00Z"),
        thread(self, "2026-10-03T11:00:00Z"),
        thread("t-ci", "2026-10-02T10:00:00Z"),
      ],
      titles: {
        "t-flaky": "Fix the flaky test",
        "t-docs": "Write the docs",
        "t-ci": "Speed up CI",
      },
      runs: { "t-flaky": run("t-flaky", "codex"), "t-docs": run("t-docs", "claude") },
    },
    open: vi.fn(),
    max,
    self,
  };
};
const chips = () =>
  [...document.querySelectorAll('.composer-shell [data-chip="threadRef"]')].map(
    (c) => c.textContent,
  );

// A thread's pull requests: #7 is merged and #12 open.
const threadPrs: PullRequests = {
  urls: ["https://github.com/o/r/pull/7", "https://github.com/o/r/pull/12"],
  get: (url) =>
    url.endsWith("/7")
      ? { pr: { state: "merged", draft: false, title: "Fix the flaky test" } as PullRequest }
      : { pr: { state: "open", draft: false, title: "Speed up CI" } as PullRequest },
  refresh: async () => {},
  act: async () => undefined,
};
const options = () =>
  [...document.querySelectorAll('[role="listbox"] [data-label]')].map((o) => o.textContent);

test("# lists the thread's pull requests, newest first, and sends the one picked as its URL, drawn as a chip in its state's color", async () => {
  const onSend = vi.fn(async () => undefined);
  const { type, press } = await withMenus(onSend, {}, threadPrs);
  await type("See #");
  expect(options()).toEqual(["#12", "#7"]);
  await press("ArrowDown");
  await press("Enter");
  await settle();
  const chip = document.querySelector('.composer-shell [data-chip="mention"]')!;
  expect(chip.textContent).toBe("#7");
  expect(chip.querySelector('[class*="text-project-violet"]')?.textContent).toBe("#7");
  await type("first");
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(
    "See https://github.com/o/r/pull/7 first",
    expect.anything(),
    [],
    [],
  );
});

test("# filters by number and title, and a heading's # still types", async () => {
  const { type, box } = await withMenus(vi.fn(), {}, threadPrs);
  await type("#fl");
  expect(options()).toEqual(["#7"]);
  await type("x");
  expect(options()).toEqual([]);
  act(() => void box.editor!.commands.clearContent(true));
  await type("#1");
  expect(options()).toEqual(["#12"]);
  act(() => void box.editor!.commands.clearContent(true));
  await type("# Title");
  expect(box.querySelector("h1")?.textContent).toBe("Title");
});

test("# opens no menu in a thread with no pull requests", async () => {
  const { type } = await withMenus(vi.fn());
  await type("#");
  expect(document.querySelector('[role="listbox"]')).toBeNull();
});

test("a failed send puts its threads back within the cap, and another computer's can't be undone back", async () => {
  let fail = (_error: string) => {};
  const onSend = vi.fn(() => new Promise<string | undefined>((resolve) => (fail = resolve)));
  const { type, press, rerender, box } = await withMenus(onSend, {
    attach: hostThreads("run-self", 2),
  });
  await drop("local", "t-flaky");
  await drop("local", "t-docs");
  await press("Enter");
  // One more while it's in flight, past the cap once the sent ones come back.
  await drop("local", "t-ci");
  await act(async () => fail("plxd is busy"));
  await settle();
  expect(chips()).toEqual(["Fix the flaky test", "Write the docs"]);

  // On another computer the chips go, and none undo brings back is sent there.
  Object.assign(window.parallax, {
    onConnectionState: () => () => {},
    connectionState: async () => ({ status: "disconnected" }),
  });
  const other = { ...hostThreads("run-other"), hostId: "ssh-box" };
  act(() => box.editor!.view.dispatch(closeHistory(box.editor!.state.tr)));
  rerender({ hostId: "ssh-box", attach: other });
  await settle();
  expect(chips()).toEqual([]);
  act(() => void box.editor!.commands.undo());
  await settle();
  box.editor!.commands.focus("end");
  onSend.mockClear();
  await type(" go");
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(expect.any(String), expect.anything(), [], []);
});

test("a pasted image chip only brings an image of a type plxd takes", async () => {
  const { box, paste } = render(vi.fn(async () => undefined));
  const svg = `data:image/svg+xml;base64,${btoa("<svg/>")}`;
  await paste([], {
    "text/plain": "[Image 1]",
    "text/html": `<p data-pm-slice="1 1 []"><span data-plx-chip="imageRef" data-imageref="" data-key="x" data-src="${svg}"></span></p>`,
  });
  await settle();
  expect(thumbnails()).toEqual([]);
  expect(chipsIn(box)).toEqual(["Removed image"]);
});

// Drops a sidebar row's drag of thread `runId` on host `hostId` on the composer.
const drop = async (hostId: string, runId: string) => {
  const data = new DataTransfer();
  dragThread(data, hostId, runId);
  // happy-dom's DragEvent takes no dataTransfer.
  const event = (type: string) =>
    Object.defineProperty(new Event(type, { bubbles: true }), "dataTransfer", { value: data });
  const form = document.querySelector(".composer-shell")!;
  act(() => {
    form.dispatchEvent(event("dragover"));
    form.dispatchEvent(event("drop"));
  });
  // A chip's view draws a moment after it's put in.
  await settle();
};

test("a sidebar row dropped on the box attaches its thread once, but not another computer's, the open one, or past the cap (PLX-378)", async () => {
  const onSend = vi.fn(async () => undefined);
  const { type, press } = await withMenus(onSend, { attach: hostThreads("run-self", 2) });
  await drop("local", "t-flaky");
  await drop("local", "t-flaky");
  await drop("local", "run-self");
  expect(chips()).toHaveLength(1);
  expect(chips()[0]).toContain("Fix the flaky test");

  await drop("ssh-box", "t-docs");
  expect(chips()).toHaveLength(1);
  await drop("local", "t-docs");
  await drop("local", "t-ci");
  expect(chips()).toHaveLength(2);

  await type("compare these");
  await press("Enter");
  // Dropped outside the text, each lands at its end, and the text names them where they are.
  expect(onSend).toHaveBeenCalledWith(
    '@"Fix the flaky test" @"Write the docs" compare these',
    expect.anything(),
    [],
    ["t-flaky", "t-docs"],
  );
  act(() => unmount());

  // Without the capability, neither a drop nor `@` attaches anything.
  const without = await withMenus(onSend);
  await drop("local", "t-flaky");
  await without.type("@flaky");
  expect(chips()).toEqual([]);
  expect(request).not.toHaveBeenCalledWith("local", "thread/search", expect.anything());
});

// A host offering `models`, as `[instance, model]`, for naming them with `@` (0110).
const offering = async (hostId: string, ...models: [string, string][]) => {
  const providers = [...new Set(models.map(([id]) => id))].map((id) => ({
    instance: { id, kind: "codex", name: id, enabled: true, args: [], env: [], models: [] },
    installed: true,
    models: models.filter((m) => m[0] === id).map((m) => ({ id: m[1].toLowerCase(), name: m[1] })),
    permissions: [],
    efforts: false,
    orchestrator: false,
  })) as unknown as ProviderInfo[];
  request.mockResolvedValueOnce({ logId: "log-1", result: { providers } } as never);
  window.parallax = { platform: "darwin", request } as Partial<ParallaxBridge> as ParallaxBridge;
  await loadProviders(hostId, true);
};
/** The composer on `hostId`, whose plxd takes models. */
const naming = (hostId: string): Partial<ComposerProps> => ({
  hostId,
  attach: { ...hostThreads("run-self"), hostId, models: true },
  menus: { hostId, repo: "r" },
});
const modelChips = () =>
  [...document.querySelectorAll('.composer-shell [data-chip="modelRef"]')].map((c) =>
    c.querySelector("[title]")!.getAttribute("title")!,
  );

test("@ finds a model by its name, spaces and all, and names it as a chip and beside the text (0110)", async () => {
  await offering(
    "m1",
    ["claude", "Fable 5.2"],
    ["codex", "GPT 6.3 Astra"],
    ["codex", "GPT 6 Luna"],
  );
  const onSend = vi.fn(async () => undefined);
  const { box, type, press, rerender } = await withMenus(onSend, naming("m1"));
  await type("Have @gpt 6.3");
  expect(options()[0]).toBe("GPT 6.3 Astra");
  await press("Enter");
  await settle();
  expect(onSend).not.toHaveBeenCalled();
  expect(modelChips()).toEqual(["Model: GPT 6.3 Astra"]);
  await type("review it and @gpt 6.3 astra");
  await press("Enter");
  await settle();
  // A space after what isn't a model's name closes the menu, so Enter sends.
  await type("agree @fable please");
  expect(options()).toEqual([]);
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith(
    'Have @"GPT 6.3 Astra" review it and @"GPT 6.3 Astra" agree @fable please',
    expect.anything(),
    [],
    [],
    {
      computers: [],
      remoteThreads: [],
      models: [{ backend: "codex", model: "gpt 6.3 astra", name: "GPT 6.3 Astra" }],
    },
  );

  // A plxd that can't take them lists none.
  rerender({ attach: { ...naming("m1").attach!, models: false } });
  act(() => void box.editor!.commands.clearContent(true));
  await type("@gpt");
  expect(options()).not.toContain("GPT 6.3 Astra");
});

test("a space after an @ lets Enter send, until the arrows pick a model, and a click still does (0110)", async () => {
  await offering("m6", ["claude", "Fable 5.2"], ["codex", "GPT 6.3 Astra"]);
  const onSend = vi.fn(async () => undefined);
  const { box, type, press } = await withMenus(onSend, naming("m6"));
  const highlighted = () => document.querySelector('[role="option"][aria-selected="true"]');
  await type("thanks @claude");
  expect(highlighted()?.textContent).toContain("Fable 5.2");
  await type(" ");
  // The menu stays, with nothing for Enter to pick, wherever the pointer is.
  expect(options()[0]).toBe("Fable 5.2");
  act(
    () =>
      void document
        .querySelector('[role="option"]')!
        .dispatchEvent(new MouseEvent("mousemove", { bubbles: true })),
  );
  expect(highlighted()).toBeNull();
  expect(box.getAttribute("aria-activedescendant")).toBeNull();
  await press("Tab");
  expect(modelChips()).toEqual([]);
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith("thanks @claude", expect.anything(), [], []);

  await type("ask @claude ");
  await press("ArrowDown");
  expect(highlighted()?.textContent).toContain("Fable 5.2");
  await press("Enter");
  await settle();
  expect(modelChips()).toEqual(["Model: Fable 5.2"]);
  await type("@claude ");
  await act(
    async () =>
      void document
        .querySelector('[role="option"]')!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
  );
  await settle();
  expect(modelChips()).toHaveLength(2);
  expect(onSend).toHaveBeenCalledTimes(1);
});

test("a model chip is deleted whole by Backspace, and copies and pastes as itself (0110)", async () => {
  await offering("m7", ["codex", "GPT 6.3 Astra"]);
  const { box, type, press, paste } = await withMenus(vi.fn(), naming("m7"));
  await type("@astra");
  await press("Enter");
  await settle();
  act(() => void box.editor!.commands.selectAll());
  const data = new DataTransfer();
  act(
    () =>
      void box.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true })),
  );
  expect(data.getData("text/plain").trim()).toBe('@"GPT 6.3 Astra"');
  // Just after the chip, ahead of the space it left.
  act(() => void box.editor!.commands.focus(2));
  await press("Backspace");
  await settle();
  expect(modelChips()).toEqual([]);
  expect(box.editor!.getText().trim()).toBe("");
  await paste([], {
    "text/plain": data.getData("text/plain"),
    "text/html": data.getData("text/html"),
  });
  await settle();
  expect(modelChips()).toEqual(["Model: GPT 6.3 Astra"]);
  const attrs = { backend: "codex", model: "gpt 6.3 astra", name: "GPT 6.3 Astra", kind: "codex" };
  expect(JSON.stringify(box.editor!.getJSON())).toContain(JSON.stringify(attrs));
});

test("a model chip is dimmed where plxd takes no models, and goes as text (0110)", async () => {
  await offering("m8", ["codex", "GPT 6.3 Astra"]);
  const onSend = vi.fn(async () => undefined);
  const { type, press, rerender } = await withMenus(onSend, naming("m8"));
  await type("@astra");
  await press("Enter");
  await settle();
  rerender({ attach: { ...naming("m8").attach!, models: false } });
  await settle();
  const asText = ["GPT 6.3 Astra can't be asked here, so its name goes as plain text."];
  expect(modelChips()).toEqual(asText);
  rerender({ inlineFiles: true });
  await settle();
  expect(modelChips()).toEqual(asText);
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith('@"GPT 6.3 Astra"', expect.anything(), [], []);
});

test("two accounts' model that is one on the draft's new computer goes once, by one name (0110)", async () => {
  await offering("m9", ["a", "Astra"], ["b", "Astra"]);
  await offering("m10", ["c", "Astra"]);
  const onSend = vi.fn(async () => undefined);
  const { type, press, rerender } = await withMenus(onSend, naming("m9"));
  await type("@astra");
  await press("Enter");
  await type("and @astra");
  await press("ArrowDown");
  await press("Enter");
  await settle();
  expect(modelChips()).toEqual(["Model: Astra (a)", "Model: Astra (b)"]);
  rerender(naming("m10"));
  await settle();
  expect(modelChips()).toEqual(["Model: Astra", "Model: Astra"]);
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith('@"Astra" and @"Astra"', expect.anything(), [], [], {
    computers: [],
    remoteThreads: [],
    models: [{ backend: "c", model: "astra", name: "Astra" }],
  });
});

test("a named model the draft's new computer can't run is dimmed and goes as text (0110)", async () => {
  await offering("m2", ["codex", "GPT 6.3 Astra"], ["claude", "Fable 5.2"]);
  await offering("m3", ["work", "Fable 5.2"]);
  const onSend = vi.fn(async () => undefined);
  const { type, press, rerender } = await withMenus(onSend, naming("m2"));
  await type("@astra");
  await press("Enter");
  await type("@fable");
  await press("Enter");
  await settle();
  rerender(naming("m3"));
  await settle();
  expect(modelChips()).toEqual([
    "GPT 6.3 Astra can't be asked here, so its name goes as plain text.",
    "Model: Fable 5.2",
  ]);
  await press("Enter");
  expect(onSend).toHaveBeenCalledWith('@"GPT 6.3 Astra" @"Fable 5.2"', expect.anything(), [], [], {
    computers: [],
    remoteThreads: [],
    models: [{ backend: "work", model: "fable 5.2", name: "Fable 5.2" }],
  });
});

test("a stopped prompt comes back with its models as chips (0110)", async () => {
  await offering("m5", ["codex", "GPT 6.3 Astra"]);
  const model = { backend: "codex", model: "gpt 6.3 astra", name: "GPT 6.3 Astra" };
  await withMenus(vi.fn(), {
    ...naming("m5"),
    onStop: async () => undefined,
    unanswered: {
      text: 'Ask @"GPT 6.3 Astra" and @"GPT 6.3 Astra"',
      images: async () => [],
      mentions: { models: [model] },
    },
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click(),
  );
  await settle();
  expect(modelChips()).toEqual(["Model: GPT 6.3 Astra", "Model: GPT 6.3 Astra"]);
});

test("a message names at most eight models (0110)", async () => {
  const names = Array.from({ length: 9 }, (_, i) => `Model ${i + 1}`);
  await offering("m4", ...names.map((name): [string, string] => ["codex", name]));
  const { type, press } = await withMenus(vi.fn(), naming("m4"));
  for (const name of names) {
    await type(`@${name}`);
    await press("Enter");
    await settle();
  }
  expect(modelChips()).toHaveLength(8);
  expect(notices.textContent).toContain("A message names at most 8 models.");
});

test("a model whose provider lacks the access level says what it's now, picked by Enter or a click (PLX-1771)", async () => {
  const { box } = render(async () => undefined, caps, {
    backend: "claude",
    started: { model: "claude-opus-5-5", effort: "high", permission: "manual" },
  });
  const opener = box
    .closest(".composer")!
    .querySelector<HTMLElement>("button:has(> .composer-model)")!;
  const menu = document.getElementById(opener.getAttribute("popovertarget")!)!;
  // What the button's tooltip says as the menu closes and gives it the focus back.
  let onClose: string | undefined;
  menu.hidePopover = () => (onClose = opener.title);
  const enter = async (query: string) => {
    const search = menu.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        query,
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(
      async () =>
        void search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
  };
  const provider = (name: string) =>
    act(async () => menu.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!.click());
  const first = () =>
    act(async () => menu.querySelector<HTMLElement>('ul [role="menuitemradio"]')!.click());

  // Another model of the same provider changes nothing else.
  await enter("sonnet");
  expect(notices.textContent).toBe("");
  // Cursor has no Supervised.
  await enter("composer");
  expect(opener.title).toMatch(/^Composer.* · Access: Auto-accept edits$/);
  expect(onClose).toBe(opener.title);
  expect(notices.textContent).toContain("Access is now Auto-accept edits");
  expect(notices.textContent).toContain("Cursor doesn't have Supervised.");
  // Codex has it, so it's back.
  await provider("Codex");
  await first();
  expect(opener.title).toMatch(/ · Access: Supervised$/);
  expect(notices.textContent).toContain("Access is now Supervised");
  expect(notices.textContent).toContain("Codex has the level you had before.");
  expect(notices.textContent).not.toContain("Auto-accept edits");
  await provider("Cursor");
  await first();
  expect(notices.textContent).toContain("Cursor doesn't have Supervised.");
  // Picking a level answers it.
  await act(async () => menu.querySelector<HTMLElement>('[data-access="bypass"]')!.click());
  expect(notices.textContent).toBe("");
});
