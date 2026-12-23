import { t } from "i18next";
import {
  ChevronLeft,
  Circle,
  CircleCheck,
  Download,
  FileText,
  Folder,
  GitMerge,
  X,
} from "lucide-react";
import { useEffect, useState, type SVGProps } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import type { SubscribeParams } from "../preload/bridge";
import type { ContextFile, ParallaxEvent } from "../protocol/generated/protocol";
import { useConnectedNow } from "./ConnectionStatus";
import { download, readSlices, retried, sizeOf } from "./documents";
import { describeError } from "./errors";
import { dayLabel, locale } from "./locale";
import { GitHubLogo } from "./logos";
import { codeComponents, highlight } from "./AgentChat";
import { IconButton } from "./ui";
import { Button } from "./ui/controls";
import { Spinner } from "./ui/marks";

/** The status board the orchestrator keeps, as `orchestrator.md` asks; its Context tab shows it as its plan. */
export const board = "notes.md";

/** Applies one of an orchestrator's events to its context files: a changed file joins or replaces its row, by path. */
function applyContextEvent(files: ContextFile[], event: ParallaxEvent): ContextFile[] {
  if (event.kind !== "context.changed") return files;
  const rest = files.filter((f) => f.path !== event.file.path);
  return [...rest, event.file].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * An orchestrator's context files, as `useOrchestratorContext` keeps them, whether they've loaded,
 * and why they didn't.
 */
export type OrchestratorContext = {
  files: ContextFile[];
  loaded?: boolean;
  error?: string;
  /** Lists them again after `error`. */
  retry?: () => void;
  /** Takes the list `context/removeFile` answers with, since no event says a file is gone. */
  onRemoved?: (files: ContextFile[]) => void;
};

/**
 * An orchestrator's shared context files (0005), by path, kept live: `context/list`, then the
 * orchestrator's `context.changed` events, starting over on `resync`. Loads only while `connected`.
 */
export function useOrchestratorContext(
  hostId: string,
  orchestrator: string,
  connected: boolean,
): OrchestratorContext {
  const [files, setFiles] = useState<ContextFile[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  const connectedNow = useConnectedNow(hostId);

  useEffect(() => {
    // Another orchestrator's files, or why they failed, never show under this one.
    setFiles([]);
    setLoaded(false);
    setError(undefined);
  }, [hostId, orchestrator, connected]);

  useEffect(() => {
    if (!connected || !connectedNow) return;
    let stopped = false;
    let unsubscribe = () => {};

    async function load() {
      unsubscribe();
      // ponytail: `context/list` has no `seq` of its own (PLX-187), so subscribe after
      // `agent/list`'s, taken first: a change that lands before the list replays, harmlessly.
      const position = await window.parallax.request(hostId, "agent/list", {
        project: orchestrator,
      });
      if (stopped) return;
      if ("error" in position) return setError(describeError(position.error));
      const list = await window.parallax.request(hostId, "context/list", { project: orchestrator });
      if (stopped) return;
      if ("error" in list) return setError(describeError(list.error));
      setFiles(list.result.files);
      setLoaded(true);
      setError(undefined);
      // `shell` leaves out the runs' output, which only the transcript reads (PLX-453). plxd
      // refuses it without `project` (PLX-1340).
      const since: SubscribeParams = {
        after: position.result.seq,
        project: orchestrator,
        shell: true,
        logId: position.logId,
      };
      unsubscribe = window.parallax.subscribe(hostId, since, (message) => {
        if (stopped) return;
        if (message.type === "resync") return void load();
        if (message.type === "error") return setError(describeError(message.error));
        setFiles((prev) => applyContextEvent(prev, message.event.event));
      });
    }

    void load();
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [hostId, orchestrator, connected, connectedNow, tries]);

  const retry = () => {
    setError(undefined);
    setTries((n) => n + 1);
  };
  return { files, loaded, error, retry, onRemoved: setFiles };
}

/**
 * A context file's content, read again whenever `file` changes: it's a new object for each
 * `context.changed` to it.
 */
function useContent(hostId: string, orchestrator: string, file: ContextFile) {
  const [content, setContent] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stopped = false;
    void window.parallax
      .request(hostId, "context/read", { project: orchestrator, path: file.path })
      .then((read) => {
        if (stopped) return;
        if ("error" in read) return setError(describeError(read.error));
        setContent(read.result.content);
        setError(undefined);
      });
    return () => {
      stopped = true;
    };
  }, [hostId, orchestrator, file]);
  return { content, error };
}

/**
 * A context file's Markdown, the user's own notes, with `components` drawing the orchestrator tab's
 * board (its headings, task circles, and links between files). It stays on react-markdown, whose
 * components can restyle elements, while transcripts use Enriched Markdown (MarkdownText).
 */
function ContextMarkdown({ text, components }: { text: string; components: Components }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={highlight}
        components={{ ...codeComponents, img: noImage, ...components }}
      >
        {text}
      </Markdown>
    </div>
  );
}

// An agent can write a context file, so its images never load, as a transcript's don't: each is a
// link with its alt text, which opens externally like any link.
const noImage: Components["img"] = ({ src, alt }) => (
  <a href={typeof src === "string" && src ? src : undefined} target="_blank" rel="noreferrer">
    {alt || t("Image")}
  </a>
);

/** A context file, rendered as Markdown with `components`. */
function ContextDoc({
  hostId,
  orchestrator,
  file,
  components,
}: {
  hostId: string;
  orchestrator: string;
  file: ContextFile;
  components: Components;
}) {
  const { content, error } = useContent(hostId, orchestrator, file);
  return (
    <article
      aria-label={file.path}
      className="context-doc min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4"
    >
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : (
        content !== undefined && <ContextMarkdown text={content} components={components} />
      )}
    </article>
  );
}

const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path);

/**
 * Whether `context/read` answers a context file as text. An artifact it never does, and one the
 * user added (0111) only where it's short UTF-8, whatever its name, so those are read as bytes.
 */
const isNote = (path: string) => isMarkdown(path) && !/^(?:artifacts|files)\//.test(path);

/** The most of a file that shows as text; a longer one is only to download. */
const maxText = 512 * 1024;

/** `bytes` as text, or undefined for a file that isn't, or is too long to show. */
function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.length > maxText) return undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * A context file that may be of any type, such as a CSV or an image: its text, Markdown with
 * `components`, or a way to download it.
 */
function OtherFile({
  hostId,
  orchestrator,
  file,
  components,
}: {
  hostId: string;
  orchestrator: string;
  file: ContextFile;
  components: Components;
}) {
  const [read, setRead] = useState<{ bytes: Uint8Array } | { error: string }>();
  // A long file is read only to download it.
  const small = file.size <= maxText;
  const load = () =>
    readSlices(hostId, async (at) => {
      const answer = await retried(hostId, () =>
        window.parallax.request(hostId, "context/readBytes", {
          project: orchestrator,
          path: file.path,
          ...at,
        }),
      );
      if ("error" in answer) throw new Error(describeError(answer.error));
      return { data: answer.result.content, size: answer.result.file.size };
    }).then(
      (bytes) => ({ bytes }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    );
  useEffect(() => {
    if (!small) return;
    let stopped = false;
    void load().then((next) => !stopped && setRead(next));
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a changed file is a new `file`.
  }, [hostId, orchestrator, file, small]);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const got = read && "bytes" in read ? read : await load();
    setSaving(false);
    if ("bytes" in got) download(file.path.split("/").at(-1)!, got.bytes);
    else setRead(got);
  };
  if (small && !read) return <Spinner label={t("Opening…")} className="mx-auto mt-10" />;
  const text = read && "bytes" in read ? textOf(read.bytes) : undefined;
  if (text !== undefined && isMarkdown(file.path))
    return (
      <article
        aria-label={file.path}
        className="context-doc min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4"
      >
        <ContextMarkdown text={text} components={components} />
      </article>
    );
  if (text !== undefined)
    return (
      <pre
        aria-label={file.path}
        className="min-h-0 flex-1 overflow-auto px-4 pt-2 pb-4 font-mono text-meta wrap-anywhere whitespace-pre-wrap select-text"
      >
        {text}
      </pre>
    );
  return (
    <div className="flex flex-col items-start gap-3 px-4 pt-3">
      {read && "error" in read ? (
        <p role="alert" className="text-body text-danger">
          {read.error}
        </p>
      ) : (
        <p className="text-body text-muted-foreground">
          {t("{{size}}. Parallax can't show this kind of file, but you can download it.", {
            size: sizeOf(file.size),
          })}
        </p>
      )}
      <Button size="sm" variant="outline" disabled={saving} onClick={() => void save()}>
        {saving ? <Spinner size="sm" /> : <Download aria-hidden />}
        {t("Download")}
      </Button>
    </div>
  );
}

/**
 * A context file's Markdown inside another view's scroll, as the orchestrator tab shows the status
 * board: tasks as circles, pull requests and issues with their icons, and links to other context
 * files that open them with `onOpen`.
 */
export function ContextBody({
  hostId,
  orchestrator,
  files,
  file,
  onOpen,
}: {
  hostId: string;
  orchestrator: string;
  files: ContextFile[];
  file: ContextFile;
  onOpen: (path: string) => void;
}) {
  const { content, error } = useContent(hostId, orchestrator, file);
  return (
    <div aria-label={file.path} className="context-doc context-board">
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : (
        content !== undefined && (
          <ContextMarkdown
            text={content}
            components={{ ...contextComponents(files, onOpen), ...boardHeadings }}
          />
        )
      )}
    </div>
  );
}

// The board's own headings sit under the orchestrator's name (h2) as the tab's sections do (h3):
// its title an h3, and its sections h4.
const boardHeadings: Components = {
  h1: ({ children }) => <h3 className="board-title">{children}</h3>,
  h2: ({ children }) => <h4 className="board-section">{children}</h4>,
};

/** The folder of the files the user added (0111), which plxd keeps apart from the agents' own. */
const added = "files/";

/** A file's path as the user knows it: what they added is under its own name, not in `files/`. */
export const shownPath = (path: string) =>
  path.startsWith(added) ? path.slice(added.length) : path;

/** An orchestrator's context files as a tree: each folder once, above its files, by path. */
function fileTree(files: readonly ContextFile[]) {
  // `key` is a folder's whole path, as two folders may share a name under different parents.
  const rows: { key: string; name: string; depth: number; at: string; file?: ContextFile }[] = [];
  const folders = new Map<string, (typeof rows)[number]>();
  const byName = (a: ContextFile, b: ContextFile) =>
    shownPath(a.path).localeCompare(shownPath(b.path), locale());
  for (const f of files.toSorted(byName)) {
    const parts = shownPath(f.path).split("/");
    parts.slice(0, -1).forEach((name, depth) => {
      const key = `${parts.slice(0, depth + 1).join("/")}/`;
      const folder = folders.get(key);
      // A folder shows when anything in it last changed.
      if (folder) folder.at = f.modifiedAt > folder.at ? f.modifiedAt : folder.at;
      else {
        const row = { key, name, depth, at: f.modifiedAt };
        folders.set(key, row);
        rows.push(row);
      }
    });
    rows.push({
      key: f.path,
      name: parts.at(-1)!,
      depth: parts.length - 1,
      at: f.modifiedAt,
      file: f,
    });
  }
  return rows;
}

/** How many of a tree's rows show before Show all. */
const treeRows = 8;

/**
 * An orchestrator's context files, as a tree of folders and files, each with when it last changed.
 * A file opens with `onOpen`, and one the user added goes with `onRemove`, where the host takes it.
 */
export function AllFiles({
  files,
  onOpen,
  onRemove,
}: {
  files: readonly ContextFile[];
  onOpen: (path: string) => void;
  onRemove?: (file: ContextFile) => void;
}) {
  const [all, setAll] = useState(false);
  const tree = fileTree(files);
  // One row more than fits shows, rather than a button in its place.
  const cut = !all && tree.length > treeRows + 1;
  return (
    <>
      <ul aria-label={t("All files")} className="flex flex-col">
        {(cut ? tree.slice(0, treeRows) : tree).map(({ key, name, depth, at, file }) => {
          const inner = (
            <>
              {file ? <FileText aria-hidden /> : <Folder aria-hidden />}
              <span className="min-w-0 flex-1 truncate text-body text-foreground">{name}</span>
            </>
          );
          const row =
            "flex h-8 min-w-0 flex-1 items-center gap-2 text-left text-faint-foreground [&_svg]:size-3.5 [&_svg]:shrink-0";
          const remove =
            file?.path.startsWith(added) && onRemove ? () => onRemove(file) : undefined;
          return (
            <li
              key={key}
              className={`group relative flex items-center rounded-lg pr-2 ${file ? "hover:bg-hover" : ""}`}
              style={{ paddingLeft: 8 + depth * 16 }}
            >
              {file ? (
                <button
                  type="button"
                  title={shownPath(file.path)}
                  onClick={() => onOpen(file.path)}
                  // Its whole row opens it, but for Remove.
                  className={`${row} before:absolute before:inset-0 before:rounded-lg`}
                >
                  {inner}
                </button>
              ) : (
                <span className={row}>{inner}</span>
              )}
              <span
                className={`shrink-0 pl-2 text-meta text-faint-foreground tabular-nums ${remove ? "group-focus-within:invisible group-hover:invisible" : ""}`}
              >
                {dayLabel(Date.parse(at), Date.now(), { month: "short", day: "numeric" })}
              </span>
              {remove && (
                <IconButton
                  size="sm"
                  reveal
                  label={t("Remove {{name}}", { name })}
                  onClick={remove}
                  className="absolute right-1"
                >
                  <X />
                </IconButton>
              )}
            </li>
          );
        })}
      </ul>
      {cut && (
        <Button size="sm" onClick={() => setAll(true)} className="mt-1">
          {t("Show all {{count}} files", {
            count: files.length,
            defaultValue_one: "Show {{count}} file",
          })}
        </Button>
      )}
    </>
  );
}

const pullRequest = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/;
const issue = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+/;
// Another file in the flat context folder, such as `archived.md` or `./archived.md`.
const contextLink = /^(?:\.\/)?([^/:?#]+)$/;

/**
 * How context files render beyond ContextMarkdown: tasks as an open or a check circle, GitHub pull
 * request and issue links with their icons, and a link to another context file as a button that
 * opens it here, off while that file doesn't exist.
 */
function contextComponents(files: ContextFile[], onOpen: (path: string) => void): Components {
  return {
    input: taskIcon,
    a: ({ href, children }) => {
      const path = href && contextLink.exec(href)?.[1];
      if (path)
        return (
          <button
            type="button"
            disabled={!files.some((f) => f.path === path)}
            onClick={() => onOpen(path)}
            className="text-accent underline-offset-2 hover:underline disabled:text-faint-foreground disabled:no-underline"
          >
            <MarkdownMark className={inlineIcon} />
            {children}
          </button>
        );
      const Icon =
        href && pullRequest.test(href) ? GitMerge : href && issue.test(href) ? GitHubLogo : null;
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {Icon && <Icon aria-hidden className={inlineIcon} />}
          {children}
        </a>
      );
    },
  };
}

const inlineIcon = "mr-1 inline size-3.5 align-[-0.15em]";

/** A task's checkbox as an open or a check circle. */
const taskIcon: Components["input"] = ({ type, checked }) =>
  type !== "checkbox" ? null : checked ? (
    <CircleCheck
      aria-label={t("Done", { context: "task" })}
      className={`${inlineIcon} text-faint-foreground`}
    />
  ) : (
    <Circle aria-label={t("Open", { context: "task" })} className={inlineIcon} />
  );

/** The Markdown mark (dcurtis/markdown-mark, CC0), sized like a lucide icon. */
function MarkdownMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 208 128" fill="currentColor" aria-hidden {...props}>
      <path d="M15 10h178a5 5 0 0 1 5 5v98a5 5 0 0 1-5 5H15a5 5 0 0 1-5-5V15a5 5 0 0 1 5-5zm0-10A15 15 0 0 0 0 15v98a15 15 0 0 0 15 15h178a15 15 0 0 0 15-15V15A15 15 0 0 0 193 0z" />
      <path d="M30 98V30h20l20 25 20-25h20v68H90V59L70 84 50 59v39zm125 0l-30-33h20V30h20v35h20z" />
    </svg>
  );
}

/** A context file opened from the Context tab, with a way back and its links to other files. */
export function ContextReader({
  hostId,
  orchestrator,
  files,
  file,
  onOpen,
  onBack,
}: {
  hostId: string;
  orchestrator: string;
  files: ContextFile[];
  file: ContextFile;
  onOpen: (path: string) => void;
  onBack: () => void;
}) {
  const Reader = isNote(file.path) ? ContextDoc : OtherFile;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onBack();
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <IconButton label={t("Back")} onClick={onBack} autoFocus>
          <ChevronLeft />
        </IconButton>
        <h2 className="min-w-0 truncate text-body font-medium" title={shownPath(file.path)}>
          {file.path === board ? t("Plan") : shownPath(file.path)}
        </h2>
      </div>
      <Reader
        key={file.path}
        hostId={hostId}
        orchestrator={orchestrator}
        file={file}
        components={contextComponents(files, onOpen)}
      />
    </div>
  );
}
