import { t } from "i18next";
import { Paperclip } from "lucide-react";
import {
  Component,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type FormEvent,
  type ReactNode,
} from "react";

import type {
  GuestEntry,
  GuestSnapshot,
  GuestSuggestion,
  GuestThread,
} from "../../protocol/generated/protocol";
import { pausedWait } from "../../protocol/connectPause";
import { ParallaxMark } from "../logos";
import {
  applyEvents,
  emptyTranscript,
  isRunning,
  rebuild,
  statusLabel,
  type Transcript,
} from "../transcript";
import { Button } from "../ui/controls";
import { Spinner } from "../ui/marks";
import {
  GuestRefused,
  type GuestFileLimits,
  type GuestProblem,
  type GuestSignIn,
} from "./guestLink";
import { Paused } from "./paused";
import { GuestRpc, GuestRpcError, latestStatus, loggedEvents, sendDraft } from "./guestThread";

/** How the page reaches its link's thread: guest.ts's, or a fake one in tests. */
export interface GuestConnector {
  /** Makes or loads this browser's key, then signs in, which binds the link the first time. */
  signIn(): Promise<GuestSignIn>;
  /** Opens the guest's socket, once signed in. */
  socket(): Promise<WebSocket>;
  /** Deletes what this browser keeps for links that expired, their keys included. */
  forget(): Promise<unknown>;
}

/** A refusal that ends the page: the link is gone or isn't this browser's. Others may pass. */
const ends = (problem: GuestProblem) =>
  problem.kind === "ended" || problem.kind === "expired" || problem.kind === "elsewhere";

/** `error` as a problem, with "ended" said as "expired" once `expiresAt` has passed. */
export function problemOf(error: unknown, expiresAt?: string, now = Date.now()): GuestProblem {
  if (error instanceof Paused) return { kind: "paused" };
  const problem = error instanceof GuestRefused ? error.problem : { kind: "failed" as const };
  if (problem.kind === "ended" && expiresAt && Date.parse(expiresAt) <= now)
    return { kind: "expired" };
  return problem;
}

/** What `problem` says to the guest. */
function problemText(problem: GuestProblem): string {
  switch (problem.kind) {
    case "expired":
      return t("This link has expired. Guest links last 24 hours. Ask for a new one.");
    case "ended":
      return t("This link has ended. Its owner stopped sharing the thread, or the link expired.");
    case "elsewhere":
      return t(
        "This link is open in another browser. A guest link works only in the first browser that opens it.",
      );
    case "offline":
      return t("The computer sharing this thread is offline or asleep.");
    case "busy":
      if (problem.error === "daily_limit")
        return t("This link used its traffic for today. It works again after midnight UTC.");
      return problem.retryAfter
        ? t("Too many connections to this thread. Try again in {{seconds}} seconds.", {
            seconds: problem.retryAfter,
          })
        : t("Too many connections to this thread. Try again shortly.");
    case "paused":
      return t("Parallax Connect is paused. It comes back by itself.");
    case "failed":
      return t("Couldn't reach the computer sharing this thread.");
  }
}

type Stage =
  | { kind: "open" }
  | { kind: "opening" }
  | { kind: "thread" }
  | { kind: "stopped"; problem: GuestProblem };

/**
 * Loads the app's transcript, which only the thread needs and is most of the page's code. ponytail:
 * this loads all of AgentChat's imports. PLX-1660 splits it.
 */
async function loadChat() {
  // guest.html's tag for the file, which holds its hash (vite.config.ts).
  const tag = document.querySelector<HTMLLinkElement>('link[fetchpriority="low"]');
  try {
    // `import` doesn't check the hash: once the browser refused the file, it would fetch it again
    // and run whatever came. A copy of the tag shares its download and says how that went, so only
    // a file that matched runs. Safari checks no such tag's hash.
    if (tag?.relList.supports("modulepreload"))
      await new Promise((resolve, reject) => {
        const copy = tag.cloneNode() as HTMLLinkElement;
        copy.addEventListener("load", resolve);
        copy.addEventListener("error", () => reject(new Error(`${tag.href} didn't load`)));
        tag.after(copy);
      });
    return await import("../AgentChat");
  } catch (error) {
    // Safari uses a tag's failed file again on every reload, until something else asks for it.
    if (tag) void fetch(tag.href, { method: "HEAD" }).catch(() => {});
    throw error;
  }
}
/** What `loadChat` brought, or nothing when it failed. */
type Chat = Partial<typeof import("../AgentChat")>;

/** Consecutive failed connections after which the page stops trying on its own. */
const MAX_RETRIES = 3;

/**
 * A guest link's page (0108): one thread, read-only, with a message box when the link allows
 * suggestions. On load it shows only Open, so a mail or chat scanner that runs the page but doesn't
 * click binds nothing. `link` is false when the address holds no whole link.
 */
export function GuestPage({ link, connector }: { link: boolean; connector: GuestConnector }) {
  const [stage, setStage] = useState<Stage>({ kind: "open" });
  const [signedIn, setSignedIn] = useState<GuestSignIn>();
  const [thread, setThread] = useState<GuestThread>();
  const [transcript, setTranscript] = useState<Transcript>(emptyTranscript);
  const [more, setMore] = useState(false);
  /** The guest's own messages, and what became of each, until its turn shows in the transcript. */
  const [messages, setMessages] = useState<readonly GuestSuggestion[]>([]);
  // Whether the socket is down: reconnecting on its own, or stopped with why.
  const [down, setDown] = useState<{ problem?: GuestProblem }>();
  const rpc = useRef<GuestRpc>(undefined);
  const seq = useRef(0);
  const failures = useRef(0);
  const leaving = useRef(false);
  /** The next try while Parallax Connect is paused. */
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      leaving.current = true;
      clearTimeout(pause.current);
      rpc.current?.close();
    },
    [],
  );

  // Loads behind Open, not before it or after the click (PLX-1828). It's in state because React's
  // `lazy` shows its fallback for 300 ms even when the code loaded long ago.
  const [chat, setChat] = useState<Chat>();
  useEffect(() => {
    loadChat().then(setChat, (error: unknown) => {
      console.error("The guest transcript didn't load", error);
      setChat({});
    });
  }, []);

  // An expired link's key opens nothing anymore, so the browser stops keeping it (PLX-1674).
  const expired = stage.kind === "stopped" && stage.problem.kind === "expired";
  useEffect(() => {
    if (expired) void connector.forget().catch(() => undefined);
  }, [expired, connector]);

  const threadId = signedIn?.threadId;
  // These read only refs and state setters, so a call from an older render's socket is current.
  const add = (entries: readonly GuestEntry[], id: string) => {
    if (!entries.length) return;
    const status = latestStatus(entries);
    if (status) setThread((before) => before && { ...before, status });
    setTranscript((before) => {
      const after = applyEvents(before, loggedEvents(entries, id), id);
      seq.current = Math.max(seq.current, after.seq);
      return after;
    });
  };

  const snapshot = (snap: GuestSnapshot) => {
    const id = snap.thread.id;
    const built = applyEvents(emptyTranscript, loggedEvents(snap.entries, id), id);
    // The snapshot stands at its own seq, past any event that showed the guest nothing.
    seq.current = Math.max(built.seq, snap.seq);
    setTranscript({ ...built, seq: seq.current });
    setThread({ ...snap.thread, status: latestStatus(snap.entries) ?? snap.thread.status });
    setMore(snap.more);
  };

  // Opens the socket and subscribes, from the last seq when there is one. Entries that arrive
  // before the subscription's answer wait for it, so a snapshot can't drop them.
  const connect = async (signed: GuestSignIn) => {
    const held: GuestEntry[] = [];
    let subscribed = false;
    const socket = await connector.socket();
    const opened = Date.now();
    const next = new GuestRpc(
      socket,
      ({ entry }) => (subscribed ? add([entry], signed.threadId) : held.push(entry)),
      () => {
        if (leaving.current || rpc.current !== next) return;
        rpc.current = undefined;
        // Before it subscribed, the call below fails, and whoever connects acts on that.
        if (!subscribed) return;
        // A socket that stayed up a minute counts as a success.
        if (Date.now() - opened > 60_000) failures.current = 0;
        void reconnect(signed);
      },
    );
    rpc.current = next;
    const answer = await next.call("guest/subscribe", {
      threadId: signed.threadId,
      ...(seq.current > 0 && { afterSeq: seq.current }),
    });
    // It can close right behind its answer, before this runs.
    if (rpc.current !== next) throw new GuestRpcError("closed");
    if (answer.snapshot) snapshot(answer.snapshot);
    subscribed = true;
    add(held, signed.threadId);
    setDown(undefined);
    // A plxd that takes files also says what became of a message.
    if (signed.canAttach) void follow(next, signed.threadId);
  };

  // Keeps `messages` as plxd has them, those from before a reload included, while `from` is open:
  // each call waits there for the next change.
  const follow = async (from: GuestRpc, id: string) => {
    let after: number | undefined;
    while (rpc.current === from)
      try {
        const answer = await from.call("guest/suggestions", {
          threadId: id,
          ...(after !== undefined && { after }),
        });
        after = answer.version;
        setMessages(answer.suggestions);
      } catch {
        // Past the link's requests a minute, plxd refuses for a while. A closed socket ends this.
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
  };

  const suggest = async (text: string, files: readonly File[], onSent: Sent) => {
    const to = rpc.current;
    if (!to || !threadId) throw new GuestRpcError("closed");
    const draft = await sendDraft(to, threadId, files, onSent);
    const { suggestion } = await to.call("guest/suggest", {
      threadId,
      text,
      ...(draft && { draft }),
    });
    setMessages((before) =>
      before.some((s) => s.id === suggestion.id) ? before : [...before, suggestion],
    );
  };

  const reconnect = async (signed: GuestSignIn): Promise<void> => {
    if (Date.parse(signed.expiresAt) <= Date.now())
      return setStage({ kind: "stopped", problem: { kind: "expired" } });
    if (failures.current >= MAX_RETRIES) return setDown({ problem: { kind: "failed" } });
    setDown({});
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures.current));
    failures.current++;
    try {
      await connect(signed);
    } catch (error) {
      const problem = problemOf(error, signed.expiresAt);
      if (ends(problem)) return setStage({ kind: "stopped", problem });
      if (problem.kind === "paused") {
        failures.current = 0;
        pause.current = setTimeout(() => void reconnect(signed), pausedWait());
        return setDown({ problem });
      }
      if (failures.current >= MAX_RETRIES) return setDown({ problem });
      void reconnect(signed);
    }
  };

  const open = async () => {
    setStage({ kind: "opening" });
    let signed: GuestSignIn | undefined;
    try {
      signed = await connector.signIn();
      setSignedIn(signed);
      await connect(signed);
      setStage({ kind: "thread" });
    } catch (error) {
      rpc.current?.close();
      rpc.current = undefined;
      const problem = problemOf(error, signed?.expiresAt);
      if (problem.kind === "paused") pause.current = setTimeout(() => void open(), pausedWait());
      setStage({ kind: "stopped", problem });
    }
  };

  const retry = () => {
    clearTimeout(pause.current);
    const over = !!signedIn && Date.parse(signedIn.expiresAt) <= Date.now();
    // A stopped page hasn't shown the thread, so it opens as the first time, signed in or not. An
    // expired link asks nothing: `reconnect` says so.
    if (!signedIn || (stage.kind === "stopped" && !over)) return void open();
    failures.current = 0;
    void reconnect(signedIn);
  };

  // Older entries, a page at a time, while there are more and none is on its way.
  const loading = useRef(false);
  const older = () => {
    const first = transcript.events?.[0]?.seq;
    if (!more || loading.current || !rpc.current || !threadId || first === undefined) return;
    loading.current = true;
    rpc.current
      .call("guest/history", { threadId, before: first })
      .then((page) => {
        setMore(page.more);
        setTranscript((before) =>
          rebuild(
            before,
            [...loggedEvents(page.entries, threadId), ...(before.events ?? [])],
            threadId,
          ),
        );
      })
      // Past the link's reads a minute, plxd refuses: the next scroll near the top tries again.
      .catch(() => undefined)
      .finally(() => (loading.current = false));
  };

  if (!link)
    return (
      <Card
        heading={t("This isn't a whole guest link")}
        body={t("Ask whoever shared it for the link again.")}
      />
    );
  switch (stage.kind) {
    case "open":
      return (
        <Card
          heading={t("A Parallax thread was shared with you")}
          body={t(
            "Open it to read along. It opens in this browser only, and no other browser can open this link after it.",
          )}
          action={
            <Button variant="primary" className="mt-6" onClick={() => void open()}>
              {t("Open")}
            </Button>
          }
        />
      );
    case "opening":
      return <Opening />;
    case "stopped":
      return (
        <Card
          heading={t("Couldn't open the thread")}
          body={<span role="alert">{problemText(stage.problem)}</span>}
          action={
            !ends(stage.problem) && (
              <Button variant="outline" className="mt-6" onClick={retry}>
                {t("Try again")}
              </Button>
            )
          }
        />
      );
    case "thread":
      if (!chat) return <Opening />;
      return (
        <ThreadView
          chat={chat}
          thread={thread}
          signedIn={signedIn!}
          transcript={transcript}
          down={down}
          onRetry={retry}
          onNearTop={more ? older : undefined}
          messages={messages}
          suggest={suggest}
        />
      );
  }
}

/**
 * Around the borrowed transcript: a part of it that throws shows a line and Try again, and the
 * page's header, connection, and message box stay. The app's parts assume a bridge and a host the
 * guest page has only in part (guestBridge.ts). When its code didn't load (`loaded`), Try again
 * reloads the page, since a deploy may have renamed the file. The link is still in the address bar
 * and its key in IndexedDB.
 */
class TranscriptBoundary extends Component<
  { loaded: boolean; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("The guest transcript failed", error, info.componentStack);
  }

  override render() {
    const { loaded, children } = this.props;
    if (loaded && !this.state.failed) return children;
    return (
      <div role="alert" className="grid flex-1 place-items-center p-6 text-center">
        <div className="flex flex-col items-center gap-3 text-body text-muted-foreground">
          {t("Part of this thread couldn't be shown.")}
          <Button
            variant="outline"
            onClick={() => (loaded ? this.setState({ failed: false }) : location.reload())}
          >
            {t("Try again")}
          </Button>
        </div>
      </div>
    );
  }
}

/** One centered step, as the hosted client's sign-in screens are (Boot.tsx). */
function Card({
  heading,
  body,
  action,
  children,
}: {
  heading?: string;
  body?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-md flex-col items-center text-center">
        <ParallaxMark className="mb-6 size-12" />
        {heading && <h1 className="text-display font-semibold tracking-tight">{heading}</h1>}
        {body && <p className="mt-2 text-body text-balance text-muted-foreground">{body}</p>}
        {action}
        {children}
      </div>
    </main>
  );
}

/** From the click on Open until the thread shows. */
function Opening() {
  return (
    <Card>
      <p className="flex items-center gap-2 text-body text-muted-foreground">
        <Spinner />
        {t("Opening the thread…")}
      </p>
    </Card>
  );
}

const noSent = new Map();

/** Hears the share of file `index` sent so far, from 0 to 1. */
type Sent = (index: number, share: number) => void;
type Suggest = (text: string, files: readonly File[], onSent: Sent) => Promise<void>;

/** What became of a guest's message, or for a plxd that doesn't tell (`told`), what happens to it. */
function fateOf({ state }: GuestSuggestion, told: boolean): string {
  if (!told) return t("Sent to the owner. They choose whether to send it.");
  if (state === "sent") return t("The owner sent it");
  if (state === "dismissed") return t("The owner dismissed it");
  return t("Waiting for the owner");
}

/** The thread: its header, its transcript, and the message box when the link takes suggestions. */
function ThreadView({
  chat: { TranscriptView, FileCard },
  thread,
  signedIn,
  transcript,
  down,
  onRetry,
  onNearTop,
  messages,
  suggest,
}: {
  chat: Chat;
  thread?: GuestThread;
  signedIn: GuestSignIn;
  transcript: Transcript;
  down?: { problem?: GuestProblem };
  onRetry: () => void;
  onNearTop?: () => void;
  messages: readonly GuestSuggestion[];
  suggest: Suggest;
}) {
  // A suggestion the owner sent shows as the turn it started, under its own id.
  const started = useMemo(
    () =>
      new Set(transcript.items.flatMap((i) => (i.kind === "user" && i.turnId ? [i.turnId] : []))),
    [transcript.items],
  );
  const shown = messages.filter((s) => !started.has(s.id));
  const until = new Date(signedIn.expiresAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex items-center gap-3 border-b border-border px-4 py-2.5">
        <ParallaxMark className="size-5 shrink-0" />
        <h1 className="min-w-0 flex-1 truncate text-body font-medium">
          {thread?.title ?? t("Untitled thread")}
        </h1>
        {thread && (
          <span className="flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
            {isRunning(thread.status) && <Spinner />}
            {statusLabel(thread.status)}
          </span>
        )}
        <span className="shrink-0 text-caption text-muted-foreground">
          {signedIn.canSuggest
            ? t("Guest until {{time}}", { time: until })
            : t("Read only until {{time}}", { time: until })}
        </span>
      </header>
      {down && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 border-b border-border px-4 py-1.5 text-caption text-muted-foreground"
        >
          {down.problem ? (
            <>
              {problemText(down.problem)}
              <Button size="sm" variant="outline" onClick={onRetry}>
                {t("Try again")}
              </Button>
            </>
          ) : (
            <>
              <Spinner />
              {t("Reconnecting…")}
            </>
          )}
        </div>
      )}
      <div className="@container flex min-h-0 flex-1 flex-col">
        <TranscriptBoundary loaded={!!TranscriptView}>
          {TranscriptView && (
            <TranscriptView
              rows={transcript.items}
              sent={noSent}
              live={!!thread && isRunning(thread.status)}
              stalled={!!down}
              turnDone={transcript.turnDone}
              {...(onNearTop && { onNearTop })}
              end={
                shown.length > 0 && (
                  <ul
                    className="flex flex-col items-end gap-3"
                    aria-label={t("Your messages")}
                    aria-live="polite"
                  >
                    {shown.map((s) => (
                      <li key={s.id} className="flex max-w-[85%] flex-col items-end gap-1">
                        {FileCard && s.files && (
                          <span className="flex flex-wrap justify-end gap-2 opacity-70">
                            {s.files.map((f, i) => (
                              <FileCard key={i} file={f.name} />
                            ))}
                          </span>
                        )}
                        {s.text && (
                          <p className="rounded-xl bg-selected px-3.5 py-2 text-reading leading-relaxed wrap-break-word whitespace-pre-wrap opacity-70">
                            {s.text}
                          </p>
                        )}
                        <span className="text-caption text-muted-foreground">
                          {fateOf(s, !!signedIn.canAttach)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )
              }
            />
          )}
        </TranscriptBoundary>
      </div>
      {signedIn.canSuggest && (
        <SuggestBox
          disabled={!!down}
          limits={signedIn.canAttach}
          FileCard={FileCard}
          send={suggest}
        />
      )}
    </main>
  );
}

/** What's wrong with `files` for one message, or undefined when plxd would take them. */
function refusedFiles(files: readonly File[], limits: GuestFileLimits): string | undefined {
  const odd = files.find((f) => !limits.types.includes(f.name.split(".").pop()!.toLowerCase()));
  if (odd)
    return t("{{name}} can't be attached. Attach images, PDFs, or plain text files.", {
      name: odd.name,
    });
  if (files.length > limits.files)
    return t("A message takes at most {{max}} files.", { max: limits.files });
  if (files.reduce((sum, f) => sum + f.size, 0) > limits.bytes)
    return t("A message's files can be at most {{size}} MB together.", {
      size: limits.bytes / 1024 / 1024,
    });
  return undefined;
}

/**
 * The guest's message box: each message waits until the owner sends or dismisses it. With `limits`
 * it takes files too, which go to the owner's computer with Send.
 */
function SuggestBox({
  send,
  disabled,
  limits,
  FileCard,
}: {
  send: Suggest;
  disabled: boolean;
  limits?: GuestFileLimits;
  FileCard: Chat["FileCard"];
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<readonly File[]>([]);
  const [busy, setBusy] = useState(false);
  // How far the files being sent are.
  const [sent, setSent] = useState<{ index: number; share: number }>();
  const [error, setError] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const attach = (added: readonly File[]) => {
    if (!limits || !added.length) return;
    const next = [...files, ...added];
    const refused = refusedFiles(next, limits);
    setError(refused);
    if (!refused) setFiles(next);
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const message = text.trim();
    if ((!message && !files.length) || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await send(message, files, (index, share) => setSent({ index, share }));
      setText("");
      setFiles([]);
    } catch (error) {
      const { kind, message = "" } = error instanceof GuestRpcError ? error : {};
      setError(
        kind === "guestRateLimited"
          ? t("Too many requests this minute. Try again shortly.")
          : kind === "guestRefused"
            ? message
            : t("The owner's computer didn't take that message."),
      );
    } finally {
      setBusy(false);
      setSent(undefined);
    }
  };
  /** The share of file `index` sent, while the message goes. */
  const shareOf = (index: number) =>
    !sent || index > sent.index ? 0 : index < sent.index ? 1 : sent.share;
  return (
    <form onSubmit={(e) => void submit(e)} className="mx-auto w-full max-w-3xl px-5 pb-4">
      <div className="rounded-prompt border border-border bg-surface shadow-composer transition-colors focus-within:border-foreground/20">
        {FileCard && files.length > 0 && (
          // Locked while they're sent: what's there now is what goes.
          <fieldset
            aria-label={t("Attached files")}
            disabled={busy}
            className="m-0 flex min-w-0 gap-2 overflow-x-auto border-0 px-3.5 pt-3.5"
          >
            {files.map((file, i) => (
              <FileCard
                key={`${file.name}-${file.lastModified}-${i}`}
                file={file}
                {...(busy && { progress: shareOf(i) })}
                onRemove={() => setFiles(files.filter((_, j) => j !== i))}
              />
            ))}
          </fieldset>
        )}
        <div className="flex items-end gap-1.5 py-1.5 pr-1.5 pl-3.5">
          <textarea
            aria-label={t("Message to the owner")}
            placeholder={t("Suggest a message")}
            rows={1}
            value={text}
            disabled={disabled}
            readOnly={busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void submit(e);
            }}
            // Safari zooms the page into a smaller box on a phone.
            className="field-sizing-content max-h-40 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-body outline-none placeholder:text-muted-foreground pointer-coarse:text-[16px]"
          />
          {limits && FileCard && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept={limits.types.map((type) => `.${type}`).join(",")}
                onChange={(e) => {
                  attach(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                aria-label={t("Attach files")}
                title={t("Attach files")}
                disabled={disabled || busy}
                onClick={() => picker.current?.click()}
                className="composer-action composer-attach shrink-0"
              >
                <Paperclip aria-hidden />
              </button>
            </>
          )}
          <Button
            type="submit"
            variant="primary"
            disabled={disabled || busy || (!text.trim() && !files.length)}
          >
            {t("Send")}
          </Button>
        </div>
      </div>
      <p
        role={error ? "alert" : undefined}
        className={`mt-1.5 px-1 text-caption ${error ? "text-danger" : "text-muted-foreground"}`}
      >
        {error ??
          t("Each message waits until the owner sends it. The agent never runs it without them.")}
      </p>
    </form>
  );
}
