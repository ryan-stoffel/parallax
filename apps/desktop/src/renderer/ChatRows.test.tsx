// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";

import type { ConnectionState, ParallaxBridge } from "../preload/bridge";
import type { AgentOutputItem, LoggedEvent } from "../protocol/generated/protocol";
import { TranscriptView } from "./AgentChat";
import type { DocRef } from "./documents";
import { OpenDocumentContext } from "./FileCards";
import "./markdownTest";
import { ThreadLinksContext } from "./threadContext";
import { emptyThreads } from "./threads";
import { emptyTranscript, rebuild } from "./transcript";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// happy-dom has no popovers.
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};
// It lays nothing out either: a tall transcript of small rows, so the list draws every one.
for (const size of ["clientHeight", "offsetHeight"])
  Object.defineProperty(HTMLElement.prototype, size, {
    get(this: HTMLElement) {
      return this.getAttribute("role") === "log" ? 10_000 : 20;
    },
  });

let unmount = () => {};
afterEach(() => act(() => unmount()));
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => {});
};

test("files an orchestrator presents show in its chat, where its tool calls don't", async () => {
  const runId = "01a0d360-1a2b-7c3d-8e4f-5a6b7c8d9e01";
  const saved = "artifacts/01a0d360-1a2b-7c3d-8e4f-5a6b7c8d9e02";
  const files = [
    { path: `${saved}/shots/after.png`, name: "after.png", kind: "png" },
    { path: `${saved}/notes.md`, name: "notes.md", kind: "file" },
  ];
  const outputs: AgentOutputItem[] = [
    { kind: "turnStarted", turnId: "t-1", text: "Show me the images" },
    { kind: "toolCall", callId: "c1", name: "Bash", input: { command: "ls artifacts" } },
    { kind: "toolResult", callId: "c1", status: "ok", output: "secret listing" },
    {
      kind: "toolCall",
      callId: "c2",
      name: "mcp__plxd__message_user",
      input: { text: "Here's the new look." },
    },
    { kind: "toolResult", callId: "c2", status: "ok", output: "Sent." },
    {
      kind: "toolCall",
      callId: "c3",
      name: "mcp__plxd__present_files",
      input: { paths: files.map((file) => file.path) },
    },
    {
      kind: "toolResult",
      callId: "c3",
      status: "ok",
      output: JSON.stringify({ presentedFiles: files, message: "Shown to the user in your chat." }),
    },
    { kind: "turnFinished" },
  ];
  // As the app builds the chat from plxd's log, so it's the same after a reload.
  const events = outputs.map((item, seq) => ({
    seq,
    time: "2026-12-25T10:00:00Z",
    event: { kind: "agent.output", runId, items: [item] },
  })) as LoggedEvent[];
  const request = vi.fn(async (_host: string, method: string, _params?: unknown) =>
    method === "agent/file"
      ? {
          logId: "l",
          result: { path: "", side: "working", exists: true, size: 4, content: "cGljdA==" },
        }
      : { error: { code: -32603, message: "not here" } },
  );
  window.parallax = {
    request,
    connectionState: async () => ({ status: "connected", capabilities: {} }) as ConnectionState,
    onConnectionState: () => () => {},
    siteIcon: async () => undefined,
  } as Partial<ParallaxBridge> as ParallaxBridge;
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = () => {};
  const open = vi.fn<(doc: DocRef) => void>();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root.render(
      <OpenDocumentContext value={open}>
        <ThreadLinksContext value={{ hostId: "h", state: emptyThreads, open: () => {} }}>
          <TranscriptView
            rows={rebuild(emptyTranscript, events, runId).items}
            sent={new Map()}
            live={false}
            orchestrator
          />
        </ThreadLinksContext>
      </OpenDocumentContext>,
    ),
  );
  unmount = () => {
    root.unmount();
    document.body.innerHTML = "";
  };
  await settle();

  const log = document.querySelector("[role='log']")!;
  expect(log.textContent).toContain("Here's the new look.");
  expect(log.textContent).not.toContain("secret listing");
  expect(log.textContent).not.toContain("Presented files");
  // Read as the orchestrator's own files, by the paths its shared context has them at.
  const read = request.mock.calls.filter(([, method]) => method === "agent/file");
  for (const { path } of files)
    expect(read.some(([, , params]) => (params as DocRef).path === path)).toBe(true);
  expect(read.every(([, , params]) => (params as DocRef).runId === runId)).toBe(true);

  const picture = log.querySelector<HTMLImageElement>('img[alt="after.png"]')!;
  expect(picture.getAttribute("src")).toBe("blob:picture");
  act(() => picture.closest("button")!.click());
  expect(document.querySelectorAll('img[alt="after.png"]').length).toBe(2);
  expect(log.querySelector('button[aria-label="Download after.png"]')).not.toBeNull();

  act(() => log.querySelector<HTMLElement>('button[aria-label="Open notes.md"]')!.click());
  expect(open).toHaveBeenCalledWith({ runId, ...files[1] });
});
