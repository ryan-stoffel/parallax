// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { FileCard } from "./FileCard";
import { GuestFileCards } from "./GuestFileCards";
import PlainText from "./PlainText";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};

// A PDF that says it has more pages than an array can hold.
const pages = 2 ** 32;
const opened = vi.fn(async (_bytes: unknown, _maxImageSize?: number) => ({
  numPages: pages,
  getPage: async (n: number) => ({
    getViewport: () => ({ width: 100, height: 100 }),
    cleanup: () => dropped(n),
  }),
  loadingTask: { destroy: async () => {} },
}));
const dropped = vi.fn();
const drawn = vi.fn(async (_pdf: unknown, n: number) => ({ toDataURL: () => `data:page-${n}` }));
vi.mock("./documents", async (original) => ({
  ...(await original<typeof import("./documents")>()),
  openPdf: (bytes: unknown, maxImageSize?: number) => opened(bytes, maxImageSize),
  drawPdfPage: (pdf: unknown, n: number) => drawn(pdf, n),
}));

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});
async function render(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(node));
}
/** Until `check` holds: a file is read outside React. */
const until = (check: () => void) => act(async () => vi.waitFor(check));

test("a PDF is drawn only once it's opened, at its first page, however many it says it has", async () => {
  await render(<GuestFileCards names={["a.pdf"]} files={[new File(["%PDF-"], "a.pdf")]} />);
  const click = (label: string) =>
    act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
  const large = () => document.querySelector("dialog");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(opened).not.toHaveBeenCalled();
  await click("Open a.pdf");
  await until(() => expect(large()?.textContent).toContain(`1 / ${pages}`));
  expect(opened.mock.calls[0]![1]).toBe(50_000_000);
  await click("Next");
  await until(() => expect(large()?.textContent).toContain(`2 / ${pages}`));
  expect(large()!.querySelector("img")!.getAttribute("src")).toBe("data:page-2");
});

test("turning fast draws one page at a time, skips those passed, and drops each once drawn", async () => {
  drawn.mockClear();
  dropped.mockClear();
  await render(<GuestFileCards names={["a.pdf"]} files={[new File(["%PDF-"], "a.pdf")]} />);
  const click = (label: string) =>
    act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
  await click("Open a.pdf");
  await until(() => expect(document.querySelector("dialog")).not.toBeNull());
  let finish = () => {};
  drawn.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return { toDataURL: () => "data:page-2" };
  });
  for (const label of ["Next", "Next", "Previous", "Next", "Previous"]) await click(label);
  expect(drawn.mock.calls.map(([, n]) => n)).toEqual([1, 2]);
  expect(dropped.mock.calls).toEqual([[1]]);
  await act(async () => finish());
  await until(() => expect(document.querySelector("dialog")!.textContent).toContain(`${pages} /`));
  expect(drawn.mock.calls.map(([, n]) => n)).toEqual([1, 2, pages]);
  expect(dropped.mock.calls).toEqual([[1], [2], [pages]]);
});

test("a PDF that takes a while says it's loading, and can be closed before it opens", async () => {
  drawn.mockClear();
  let ready = () => {};
  const answer = opened.getMockImplementation()!;
  opened.mockImplementationOnce(async (bytes) => {
    await new Promise<void>((resolve) => (ready = resolve));
    return answer(bytes);
  });
  await render(<GuestFileCards names={["a.pdf"]} files={[new File(["%PDF-"], "a.pdf")]} />);
  const click = (label: string) =>
    act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
  await click("Open a.pdf");
  expect(document.querySelector("dialog")).toBeNull();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(document.querySelector("dialog")?.textContent).toContain("Loading…");
  await click("Close");
  expect(document.querySelector("dialog")).toBeNull();
  await act(async () => ready());
  expect(drawn).not.toHaveBeenCalled();
});

test("a guest's sent PDF shows by its name alone, and the owner's by its first page", async () => {
  drawn.mockClear();
  const request = vi.fn(async () => ({ result: { data: btoa("%PDF-"), size: 5 } }));
  Object.assign(window, {
    parallax: { request, connectionState: async () => ({ status: "connected", capabilities: {} }) },
  });
  const cards = (
    <>
      <FileCard hostId="host" file="/data/uploads/guest-01a0/theirs.pdf" />
      <FileCard hostId="host" file={String.raw`C:\data\uploads\guest-01a1\theirs.PDF`} />
      <FileCard hostId="host" file="/data/uploads/01a2/mine.pdf" />
    </>
  );
  await render(cards);
  await until(() => expect(document.querySelectorAll("img")).toHaveLength(1));
  expect(request.mock.calls).toEqual([
    ["host", "host/readUpload", { path: "/data/uploads/01a2/mine.pdf" }],
  ]);
  expect(document.body.textContent).toContain("theirs.pdf");
});

test("a text file marks each character that shows nothing, and none its text needs", async () => {
  const marks = () => document.querySelectorAll(".cm-specialChar").length;
  const one = "\u{e0061} \u{fe01} \u{e0110} \u2060 \u200b \u3164 \u115f a\u200d a\ufe0f \u202e";
  await render(<PlainText text={one} label="notes.txt" />);
  expect(marks()).toBe(10);
  act(() => root?.unmount());
  const tag = (c: string) => String.fromCodePoint(0xe0000 + c.charCodeAt(0));
  const flags = ["gbeng", "gbsct", "gbwls"]
    .map((name) => `\u{1f3f4}${Array.from(name, tag).join("")}\u{e007f}`)
    .join(" ");
  const needed = `é ❤\ufe0f 👩🏽\u200d💻 🏳\ufe0f\u200d🌈 1\ufe0f\u20e3 ${flags} می\u200cخواهم क्\u200dष`;
  await render(<PlainText text={needed} label="notes.txt" />);
  expect(marks()).toBe(0);
});
