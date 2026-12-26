import { t } from "i18next";
import {
  ArrowUp,
  Brain,
  Cpu,
  FilePen,
  Hand,
  ListChecks,
  LockOpen,
  LoaderCircle,
  Mic,
  Minimize2,
  Plus,
  Pencil,
  Quote,
  Sparkles,
  SquareSlash,
  X,
  Zap,
} from "lucide-react";
import Blockquote from "@tiptap/extension-blockquote";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlock from "@tiptap/extension-code-block";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import Italic from "@tiptap/extension-italic";
import {
  BulletList,
  ListItem,
  ListKeymap,
  OrderedList,
  TaskItem,
  TaskList,
} from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import Strike from "@tiptap/extension-strike";
import Text from "@tiptap/extension-text";
import { Dropcursor, Gapcursor, UndoRedo } from "@tiptap/extensions";
import {
  DOMParser as HtmlParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  EditorContent,
  isMacOS,
  markInputRule,
  wrappingInputRule,
  type Mark,
  Node as TiptapNode,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type Editor,
  type NodeViewProps,
} from "@tiptap/react";
import { defaultMarkdownSerializer, MarkdownSerializer } from "prosemirror-markdown";
import {
  createContext,
  Fragment as ReactFragment,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

import { msg } from "../i18n";
import type {
  AgentCommand,
  AgentEffort,
  AgentPermission,
  AgentRun,
  OrchestratorPermission,
  PromptImage,
  RemoteThreadRef,
} from "../protocol/generated/protocol";
import { lastPrompt } from "./attention";
import { sizeOf } from "./documents";
import type { ComposerContents } from "./drafts";
import {
  staleContext,
  threadUsageOf,
  tokensShort,
  UsageRing,
  type ComposerUsageData,
} from "./ComposerUsage";
import type { RequestUsage, ThreadUsage } from "./transcript";
import { EffortMenu } from "./EffortMenu";
import { accessPrefs } from "./accessPrefs";
import { FileCard } from "./FileCard";
import { citationText, CommentBox, type Citation } from "./Cite";
import { numberOf } from "./github";
import { GitHubLogo } from "./logos";
import { Chip, fileIcon, Mention, PullRequestsContext } from "./Mention";
import { hostIcon } from "./RunTargetMenu";
import { lookOf as lookOfPr } from "./pr/parts";
import { imageFromUrl, imageUrl, readImage, type ImageCaps } from "./images";
import { Lightbox } from "./Lightbox";
import { encodedImage, withFiles } from "./attachments";
import { IMAGES_REFUSED, MAX_INLINE_BYTES, readTextFile, withInlineFiles } from "./remoteControl";
import { uploadFiles, type UploadCaps } from "./uploads";
import { ModelMenu, type AccessChoice } from "./ModelMenu";
import { ScrollThumb } from "./ScrollThumb";
import { dismiss, notify } from "./notifications";
import { behaviorPrefs, chatPrefs, newThreadPrefs, type RepoPrefs } from "./prefs";
import { accessLevels } from "./catalog";
import {
  accountFor,
  modelsFor,
  nameModel,
  refKey,
  refsOf,
  sentModels,
  typingModel,
  useCatalog,
  type Catalog,
  type Instance,
  type Model,
  type NamedModel,
  type Provider,
  type RunOptions,
  type SentModels,
} from "./models";
import { kindOf, logoOf } from "./providers";
import { RepoIcon } from "./Sidebar";
import {
  agentWorkOn,
  ComputerChip,
  lookOf,
  ModelChip,
  readAgentWork,
  ThreadRefChip,
  type AttachThreads,
  type Mentions,
  type OtherComputer,
} from "./threadContext";
import type { ThreadsState } from "./threads";
import { draggedThread, threadDragType } from "./threadDrag";
import { stored } from "./stored";
import { countSentPrompt } from "./supportPrompt";
import type { PickerOption } from "./ui";
import { useVoice } from "./useVoice";
import { VoicePill } from "./VoicePill";
import { cleanDictation, voiceText } from "./voiceText";

const access = (value: AgentPermission, icon: ReactNode): PickerOption => ({
  value,
  ...accessLevels[value],
  icon,
});

// The access levels (catalog.ts), each with its icon, in English: show the label and description
// with `t`.
export const accessOptions: Record<AgentPermission, PickerOption> = {
  manual: access("manual", <Hand />),
  edit: access("edit", <FilePen />),
  auto: access("auto", <Sparkles />),
  plan: access("plan", <ListChecks />),
  bypass: access("bypass", <LockOpen />),
};

/** What the inline chips read to draw themselves: the attached images, how to remove one, the
 * host's threads and models, and the other computers. */
const RefsContext = createContext<{
  images: readonly PromptImage[];
  removeImage?: (i: number) => void;
  threads?: ThreadsState;
  others?: readonly OtherComputer[];
  catalog?: Catalog;
  models?: SentModels;
}>({
  images: [],
});

// Each image's key, by identity, for its place in the text. A draft and a failed send's put-back
// keep the same image objects, so their chips find them again. Random, since a copied chip can
// outlive the app: a counter would start over and name another image.
const imageKeys = new WeakMap<PromptImage, string>();
function imageKey(image: PromptImage): string {
  let key = imageKeys.get(image);
  if (key === undefined) imageKeys.set(image, (key = crypto.randomUUID()));
  return key;
}

/** The inline nodes that stand for something attached, each drawn as a chip and deleted whole. */
const chipNodes = new Set([
  "mention",
  "threadRef",
  "computerRef",
  "remoteThreadRef",
  "modelRef",
  "imageRef",
  "citeRef",
]);

/** An inline atom drawn by `view`, with `attrs` as its attributes. */
const chipNode = (
  name: string,
  attrs: Record<string, unknown>,
  view: (props: NodeViewProps) => ReactNode,
) =>
  TiptapNode.create({
    name,
    group: "inline",
    inline: true,
    atom: true,
    selectable: false,
    addAttributes: () =>
      Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { default: v }])),
    parseHTML: () => [
      {
        tag: `span[data-${name}]`,
        getAttrs: (el) =>
          Object.fromEntries(Object.keys(attrs).map((k) => [k, el.getAttribute(`data-${k}`)])),
      },
    ],
    // `data-plx-chip` marks the box's own chips on the clipboard, for paste.
    renderHTML: ({ node }) => [
      "span",
      {
        "data-plx-chip": name,
        [`data-${name}`]: "",
        ...Object.fromEntries(Object.keys(attrs).map((k) => [`data-${k}`, node.attrs[k]])),
      },
    ],
    addNodeView: () =>
      ReactNodeViewRenderer(
        (props: NodeViewProps) => (
          <NodeViewWrapper as="span" data-chip={name}>
            {view(props)}
          </NodeViewWrapper>
        ),
        { as: "span" },
      ),
  });

// A picked /skill, @file, or #pull request: one node, drawn as a chip and deleted whole, holding the
// token it sends.
const MentionNode = chipNode("mention", { token: "" }, ({ node }) => (
  <Mention token={node.attrs["token"] as string} />
)).extend({
  renderText: ({ node }) => node.attrs["token"] as string,
  // Backspace just after any chip takes it whole, which the browser does unreliably for an
  // uneditable span.
  addKeyboardShortcuts: () => ({
    Backspace: ({ editor }) => {
      const { empty, $from, from } = editor.state.selection;
      const before = $from.nodeBefore;
      if (!empty || !before || !chipNodes.has(before.type.name)) return false;
      return editor.commands.deleteRange({ from: from - before.nodeSize, to: from });
    },
  }),
});

// An attached thread in the text (PLX-378): sent as its title, `@"Title"`, beside its run id.
const ThreadRefNode = chipNode("threadRef", { runId: "", title: "" }, ({ node }) => {
  const { threads } = useContext(RefsContext);
  return (
    <ThreadRefChip
      state={threads}
      runId={node.attrs["runId"] as string}
      saved={node.attrs["title"] as string}
    />
  );
});

// A computer named in the text (0101): sent as its name, `@"Name"`, beside its relay id.
const ComputerRefNode = chipNode("computerRef", { computer: "", name: "" }, ({ node }) => {
  const { others } = useContext(RefsContext);
  const other = others?.find((o) => o.relayId === node.attrs["computer"]);
  return <ComputerChip host={other?.host} name={node.attrs["name"] as string} />;
});

// A thread on another computer in the text (0101): sent as its title, as a thread here is.
const RemoteThreadRefNode = chipNode(
  "remoteThreadRef",
  { computer: "", runId: "", title: "" },
  ({ node }) => {
    const { others } = useContext(RefsContext);
    const other = others?.find((o) => o.relayId === node.attrs["computer"]);
    return (
      <ThreadRefChip
        state={other?.state}
        runId={node.attrs["runId"] as string}
        saved={node.attrs["title"] as string}
        on={other?.host}
      />
    );
  },
);

// A model named in the text (0110): sent as its name, `@"GPT 6.3 Astra"`, beside its instance and id.
const ModelRefNode = chipNode(
  "modelRef",
  { backend: "", model: "", name: "", kind: "" },
  ({ node }) => {
    const { catalog, models } = useContext(RefsContext);
    const named = node.attrs as NamedModel;
    const key = refKey(named);
    // One just put in isn't in `models` until the box renders.
    const runs = models?.has(key) ? models.get(key) : named;
    const instance = catalog?.instances.find((i) => i.id === runs?.backend);
    return (
      <ModelChip
        Logo={logoOf(instance ?? { kind: named.kind, name: "" })}
        name={runs?.name ?? named.name}
        missing={!runs}
      />
    );
  },
);

/** A pasted image where it was pasted: its number among the images, as a tag in the line. The image
 * itself is in the tray over the text. Hovering shows an X over its end that removes the image. */
function ImageRef({ imageKey: key }: { imageKey: string }) {
  const { images, removeImage } = useContext(RefsContext);
  const i = images.findIndex((image) => imageKey(image) === key);
  if (i < 0) return <Chip tone="image">{t("Removed image")}</Chip>;
  return (
    <span contentEditable={false} className="group/chip relative inline-block leading-none">
      <Chip tone="image">{t("Image {{number}}", { number: i + 1 })}</Chip>
      {removeImage && (
        // Over the tag's end, so it takes no room in the line.
        <button
          type="button"
          aria-label={t("Remove image {{number}}", { number: i + 1 })}
          onClick={() => removeImage(i)}
          className="invisible absolute top-1/2 -right-2 grid size-4 -translate-y-1/2 place-items-center rounded-full border border-border bg-surface text-muted-foreground group-hover/chip:visible hover:text-foreground"
        >
          <X aria-hidden className="size-2.5" />
        </button>
      )}
    </span>
  );
}

// A pasted image's place in the text: sent as `[Image N]`, its number among the message's images.
// `src` is set only on the clipboard: the image as a data URL, so a copied prompt brings it along.
const ImageRefNode = chipNode("imageRef", { key: "", src: null }, ({ node }) => (
  <ImageRef imageKey={node.attrs["key"] as string} />
));

/**
 * Cited agent text (Cite.tsx), drawn as the quote it's sent as: a card the box's width, on lines of
 * its own, with the text cut to two lines over the user's comment in full, and a pencil to edit it.
 */
function CiteRef({ node, updateAttributes, editor }: NodeViewProps) {
  const { quote, comment } = node.attrs as Citation;
  const [editing, setEditing] = useState<DOMRect>();
  // Back to the box, where typing goes on, unless a click away put focus somewhere else.
  const close = () => {
    setEditing(undefined);
    // Closing gives focus back to the pencil, in the box.
    const at = document.activeElement;
    const away =
      at && at !== document.body && !editor.view.dom.contains(at) && !at.closest("[popover]");
    if (!away) editor.commands.focus();
  };
  return (
    <>
      {/* Inline at the box's full width, so ProseMirror's separator before it at a line's start
          shares its line and typing after it starts the next. `whitespace-normal`, since
          ProseMirror's own CSS sets uneditable nodes' white space, and spans, since a paragraph
          can't hold a div. */}
      <span
        contentEditable={false}
        title={quote}
        className="my-1 inline-flex w-full items-start gap-2 rounded-md border-l-2 border-accent bg-accent/10 py-1.5 pr-1.5 pl-2.5 align-top whitespace-normal"
      >
        <Quote aria-hidden className="mt-[0.2em] size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-muted-foreground">{quote}</span>
          {comment && <span className="mt-0.5 block text-foreground">{comment}</span>}
        </span>
        <button
          type="button"
          aria-label={t("Edit comment")}
          onClick={(e) =>
            setEditing(e.currentTarget.closest("[data-chip]")!.getBoundingClientRect())
          }
          className="inline-flex shrink-0 rounded-md p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        >
          <Pencil aria-hidden className="size-3.5" />
        </button>
      </span>
      {editing && (
        <CommentBox
          at={editing}
          initial={comment}
          onClose={close}
          onSave={(comment) => {
            updateAttributes({ comment });
            close();
          }}
        />
      )}
    </>
  );
}

// Cited agent text with the user's comment, sent on lines of its own as citationText writes it.
const CiteRefNode = chipNode("citeRef", { quote: "", comment: "" }, CiteRef).extend({
  renderText: ({ node }) => citationText(node.attrs as Citation),
});

/** `fragment` with each image chip in it replaced by what `map` makes of it, or dropped for null. */
function mapImageRefs(
  fragment: Fragment,
  map: (node: ProseMirrorNode) => ProseMirrorNode | null,
): Fragment {
  const nodes: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    if (node.type.name === "imageRef") {
      const mapped = map(node);
      if (mapped) nodes.push(mapped);
    } else nodes.push(node.isLeaf ? node : node.copy(mapImageRefs(node.content, map)));
  });
  return Fragment.fromArray(nodes);
}

/** The run ids of the threads attached in `doc`, in order, once each. */
function threadsIn(doc: ProseMirrorNode): string[] {
  const ids: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === "threadRef") ids.push(node.attrs["runId"] as string);
  });
  return [...new Set(ids)];
}

/** The most computers, threads on other computers (0101), and models (0110) a message names. */
const maxMentions = 8;

/** The computers, threads on them, and models that `doc` names, in order, once each. */
function mentionsIn(doc: ProseMirrorNode) {
  const computers = new Set<string>();
  const remoteThreads = new Map<string, RemoteThreadRef>();
  const models = new Map<string, NamedModel>();
  doc.descendants((node) => {
    if (node.type.name === "computerRef") computers.add(node.attrs["computer"] as string);
    if (node.type.name === "remoteThreadRef")
      remoteThreads.set(node.attrs["runId"] as string, {
        computer: node.attrs["computer"] as string,
        runId: node.attrs["runId"] as string,
        title: node.attrs["title"] as string,
      });
    if (node.type.name === "modelRef") {
      const named = node.attrs as NamedModel;
      const key = `${named.backend}/${named.model}`;
      if (!models.has(key)) models.set(key, named);
    }
  });
  return {
    computers: [...computers],
    remoteThreads: [...remoteThreads.values()],
    models: [...models.values()],
  };
}

/**
 * A transaction turning each `@"Title"` in `state`'s text whose title `titled` knows into that
 * chip, a node's name and attributes, or undefined for none, such as a stopped prompt put back as
 * text.
 */
function chipsIn(
  state: EditorState,
  titled: ReadonlyMap<string, { node: string; attrs: Record<string, string> }>,
) {
  const { tr } = state;
  state.doc.descendants((node, pos, parent) => {
    if (!node.isText || parent?.type.spec.code) return;
    for (const m of node.text!.matchAll(/@"([^"]*)"/g)) {
      const known = titled.get(m[1]!);
      if (known === undefined) continue;
      const from = pos + m.index;
      const chip = state.schema.nodes[known.node]!.create(known.attrs);
      tr.replaceWith(tr.mapping.map(from), tr.mapping.map(from + m[0].length), chip);
    }
  });
  return tr.docChanged ? tr.setMeta("addToHistory", false) : undefined;
}

/**
 * A transaction removing every `name` node in `state` that `drop` picks, or undefined for none.
 * It isn't an undo step, so undo can't bring them back.
 */
function withoutNodes(state: EditorState, name: string, drop: (node: ProseMirrorNode) => boolean) {
  const { tr } = state;
  state.doc.descendants((node, pos) => {
    if (node.type.name !== name || !drop(node)) return;
    // With the space put in after it, so no double space is left.
    let end = pos + node.nodeSize;
    if (state.doc.textBetween(end, Math.min(end + 1, state.doc.content.size)) === " ") end++;
    tr.delete(tr.mapping.map(pos), tr.mapping.map(end));
  });
  return tr.docChanged ? tr.setMeta("addToHistory", false) : undefined;
}

/** `mark`, formatted as you type only by text that `find` matches. */
const typedAs = (mark: Mark, find: RegExp) =>
  mark.extend({
    addInputRules() {
      return [markInputRule({ find, type: this.type })];
    },
  });

// The box's editor: typed Markdown (`- `, `1. `, `[ ] `, ```` ``` ````, `> `, `#`, `**bold**`,
// `*italic*`, `~~struck~~`, `` `code` ``) formats as you type, as T3 Code's does. Nothing else
// rewrites what's typed: bold and italic come from `**` and `*` only, with no space just inside
// them (as in CommonMark), so `__init__`, `_private_`, and `a * b * c` stay as they are, and there's
// no `---` rule, so a diff's `--- a/file` stays text. Links and
// underline have no place in a prompt, and a trailing empty line after a list or code block would
// only add height. These are StarterKit's extensions in its order, listed one by one because
// StarterKit bundles the ones it disables too, Link and linkifyjs among them.
const extensions = [
  Blockquote,
  BulletList,
  Code,
  CodeBlock,
  Document,
  Dropcursor,
  Gapcursor,
  HardBreak,
  Heading,
  UndoRedo,
  ListItem,
  ListKeymap,
  OrderedList,
  // `[ ] ` or `[x] ` at a line's start, as GitHub's task lists.
  TaskList,
  TaskItem.extend({
    // Only `[ ]` or `[x]`: Tiptap's own also takes `[]`, as in `[] is an empty array`.
    addInputRules() {
      return [
        wrappingInputRule({
          find: /^\s*\[([ xX])\]\s$/,
          type: this.type,
          getAttributes: (match) => ({ checked: match[1] !== " " }),
        }),
      ];
    },
  }).configure({ nested: true }),
  Paragraph,
  // `~~struck~~`, with no space just inside, as bold and italic.
  typedAs(Strike, /(?:^|\s)(~~([^~\s](?:[^~]*[^~\s])?)~~)$/),
  Text,
  MentionNode,
  ThreadRefNode,
  ComputerRefNode,
  RemoteThreadRefNode,
  ModelRefNode,
  ImageRefNode,
  CiteRefNode,
  typedAs(Bold, /(?:^|\s)(\*\*([^*\s](?:[^*]*[^*\s])?)\*\*)$/),
  typedAs(Italic, /(?:^|\s)(\*([^*\s](?:[^*]*[^*\s])?)\*)$/),
];

// What's sent is the box as Markdown. Text goes out as typed, unescaped, since the agent reads it
// raw: `foo_bar` and `<div>` stay as they are.
const { nodes, marks } = defaultMarkdownSerializer;
const markdown = new MarkdownSerializer(
  {
    // Paragraphs, headings, and quotes share the defaults' names.
    ...nodes,
    listItem: nodes["list_item"]!,
    bulletList: (state, node) => state.renderList(node, "  ", () => "- "),
    orderedList: (state, node) => {
      // Nested lines indent as far as the widest number reaches.
      const start = node.attrs["start"] as number;
      const width = `${start + node.childCount - 1}. `.length;
      state.renderList(node, " ".repeat(width), (i) => `${start + i}. `.padEnd(width));
    },
    codeBlock: (state, node) => {
      // A fence longer than any run of backticks in the code.
      const runs = node.textContent.match(/`{3,}/g) ?? [];
      const fence = "`".repeat(Math.max(2, ...runs.map((r) => r.length)) + 1);
      state.write(`${fence}${(node.attrs["language"] as string | null) ?? ""}\n`);
      state.text(node.textContent, false);
      state.ensureNewLine();
      state.write(fence);
      state.closeBlock(node);
    },
    taskList: (state, node) =>
      state.renderList(node, "  ", (i) => (node.child(i).attrs["checked"] ? "- [x] " : "- [ ] ")),
    taskItem: nodes["list_item"]!,
    // Not beside a citation, which already sits a paragraph apart.
    hardBreak: (state, _node, parent, index) => {
      const cited = (i: number) => parent.maybeChild(i)?.type.name === "citeRef";
      if (!cited(index - 1) && !cited(index + 1)) state.write("\n");
    },
    mention: (state, node) => state.text(node.attrs["token"] as string, false),
    threadRef: (state, node) => state.text(`@"${node.attrs["title"] as string}"`, false),
    computerRef: (state, node) => state.text(`@"${node.attrs["name"] as string}"`, false),
    remoteThreadRef: (state, node) => state.text(`@"${node.attrs["title"] as string}"`, false),
    modelRef: (state, node) => {
      const named = node.attrs as NamedModel;
      const sent = (state.options as Naming).models?.get(refKey(named));
      state.text(`@"${(sent ?? named).name}"`, false);
    },
    imageRef: (state, node) => {
      const name = (state.options as Naming).imageName?.(node.attrs["key"] as string);
      if (name) state.text(`[${name}]`, false);
    },
    // A paragraph apart from the text around it.
    citeRef: (state, node, parent, index) => {
      const before = index > 0 ? "\n\n" : "";
      const after = index < parent.childCount - 1 ? "\n\n" : "";
      state.text(`${before}${citationText(node.attrs as Citation)}${after}`, false);
    },
    // Text beside a citation, which sits a paragraph apart, without the spaces around the chip.
    text: (state, node, parent, index) => {
      const cited = (i: number) => parent.maybeChild(i)?.type.name === "citeRef";
      let text = node.text!;
      if (cited(index - 1)) text = text.trimStart();
      if (cited(index + 1)) text = text.trimEnd();
      state.text(text, false);
    },
  },
  {
    // So does inline code.
    ...marks,
    bold: marks["strong"]!,
    italic: marks["em"]!,
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  },
);

// Lines typed with Shift+Enter are paragraphs, which Markdown would send a blank line apart. They
// go out a line apart, as typed: each run of them is joined into one, with line breaks.
function asLines(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isTextblock) return node;
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => {
    const last = children.at(-1);
    if (last?.type.name === "paragraph" && child.type.name === "paragraph") {
      const lineBreak = child.type.schema.nodes["hardBreak"]!.create();
      children[children.length - 1] = last.copy(
        last.content.addToEnd(lineBreak).append(child.content),
      );
    } else children.push(asLines(child));
  });
  return node.copy(Fragment.from(children));
}

/** How the text names what its chips stand for: a pasted image by its number among the images, and
 * a model by the name it goes out with. */
interface Naming {
  imageName?: (key: string) => string | undefined;
  models?: SentModels;
}

const toMarkdown = (node: ProseMirrorNode, naming: Naming = {}) =>
  markdown.serialize(asLines(node), { tightLists: true, ...naming } as never);

// Whether copied HTML has text of its own, not just an image. A parsed document is inert: nothing
// in it runs or loads.
const hasText = (html: string) =>
  !!new DOMParser().parseFromString(html, "text/html").body.textContent?.trim();

// Copied HTML as plain text, a line for each block the editor's parser reads in it.
const htmlText = (html: string, schema: Schema) => {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const doc = HtmlParser.fromSchema(schema).parse(body);
  return doc.textBetween(0, doc.content.size, "\n");
};

/**
 * Whether a key press is one of the editor's formatting shortcuts, as its extensions bind them:
 * Mod with B, I, or E (bold, italic, code), with Shift and S, B, I, 7, 8, or 9 (strike, quote,
 * bold, italic, lists), or with Alt and 1 to 6 or C (headings, code block).
 */
function formats(event: KeyboardEvent) {
  const mac = isMacOS();
  if (!(mac ? event.metaKey : event.ctrlKey)) return false;
  const typed = /^[a-z0-9]$/i.test(event.key);
  // Ctrl+Alt off macOS is how Windows reports AltGr, which types a character, as "@" for
  // AltGr+2 on a Spanish keyboard: only what it types counts, as in the editor's own keymaps.
  if (!typed && !mac && event.altKey) return false;
  // The key by its place where Shift or Alt change what it types, as "*" for 8.
  const key = typed
    ? event.key.toLowerCase()
    : event.code.replace(/^(Key|Digit)/, "").toLowerCase();
  if (event.altKey) return !event.shiftKey && /^[1-6c]$/.test(key);
  return (event.shiftKey ? /^[sbi789]$/ : /^[bie]$/).test(key);
}

// The most base64 one image can be: an even share of the total cap, so any number of them up to
// the most fits it.
const imageShare = ({ maxImages, maxImageBytes, maxTotalBytes }: ImageCaps) =>
  Math.min(maxImageBytes, Math.floor(maxTotalBytes / maxImages));

/**
 * Supervised's description where its requests are denied, by why (`ComposerProps.manualDenied`),
 * in English for `t`.
 */
const manualDenials = {
  host: msg(
    "Asks before edits and commands. This host's plxd can't show those requests, so they're denied.",
  ),
  run: msg(
    "Asks before edits and commands. This chat started before Parallax could show those requests, so they're denied.",
  ),
};

/** What a `/`, `@`, or `#` at the start of a word, up to the cursor, is typing: its kind, what
 * follows it, and where it is, for the menus. A space ends it, but in an `@` that `spaced` says
 * goes on, as a model's name does. */
interface Trigger {
  kind: "/" | "@" | "#";
  query: string;
  from: number;
  to: number;
}

function triggerAt(editor: Editor, spaced: (query: string) => boolean): Trigger | undefined {
  const { $from, empty } = editor.state.selection;
  if (!empty || $from.parent.type.spec.code) return undefined;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const long = /(?:^|\s)(@)([^\s@\ufffc][^@\ufffc]*\s[^@\ufffc]*)$/.exec(before);
  const match =
    /(?:^|\s)([/@#])(\S*)$/.exec(before) ?? (long && spaced(long[2]!) ? long : undefined);
  if (!match) return undefined;
  const query = match[2]!;
  return {
    kind: match[1] as Trigger["kind"],
    query,
    from: $from.pos - query.length - 1,
    to: $from.pos,
  };
}

/**
 * A transaction turning each `known` `/skill`, `@path`, or pull request URL in `state`'s text into a mention, or
 * undefined if there's none. One that ends at the cursor is still being typed and stays text. It
 * isn't an undo step of its own, so undo takes back what was typed, nor an edit, so a recalled
 * prompt stays recalled for Up and Down.
 */
function tokensIn(state: EditorState, known: (token: string) => boolean) {
  const { tr, selection } = state;
  state.doc.descendants((node, pos, parent) => {
    if (!node.isText || parent?.type.spec.code || node.marks.some((m) => m.type.spec.code)) return;
    for (const m of node.text!.matchAll(/(?<=^|\s)([/@]\S+|https:\/\/\S+)/g)) {
      const from = pos + m.index;
      const to = from + m[1]!.length;
      if (!known(m[1]!) || (selection.empty && selection.from === to)) continue;
      const mention = state.schema.nodes["mention"]!.create({ token: m[1] });
      tr.replaceWith(tr.mapping.map(from), tr.mapping.map(to), mention);
    }
  });
  return tr.docChanged ? tr.setMeta("addToHistory", false).setMeta("recall", true) : undefined;
}

/** `items` whose name starts with `query`, then those that only contain it, each in order. */
function byName<T>(items: T[], query: string, name: (item: T) => string): T[] {
  const q = query.toLowerCase();
  const starts = (item: T) => name(item).toLowerCase().startsWith(q);
  return [
    ...items.filter(starts),
    ...items.filter((item) => !starts(item) && name(item).toLowerCase().includes(q)),
  ];
}

/** The most files the `@` menu shows. */
const maxFiles = 50;

/** The most threads the `@` menu shows. */
const maxThreadRows = 6;
// The notification of why something wasn't attached, which the next one replaces.
const attachKey = "composer/attach";
/** The notice that picking a model changed the access level. */
const accessKey = "composer/access";

/**
 * `paths` matching `query`: those whose file name starts with it, then those that contain it,
 * then those that have its letters in order, at most `maxFiles`.
 */
function matchPaths(paths: readonly string[], query: string): string[] {
  const q = query.toLowerCase();
  const rank = (path: string) => {
    const p = path.toLowerCase();
    if (p.slice(p.lastIndexOf("/") + 1).startsWith(q)) return 0;
    if (p.includes(q)) return 1;
    let i = 0;
    for (const c of p) if (c === q[i]) i++;
    return i === q.length ? 2 : 3;
  };
  return paths
    .map((path) => ({ path, rank: rank(path) }))
    .filter((p) => p.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, maxFiles)
    .map((p) => p.path);
}

/** The commands the composer's own controls take, which no CLI gets (PLX-359). */
const ownCommands = new Set(["model", "effort", "fast", "permissions"]);

// Each CLI's commands by host, backend, and folder, kept while the app runs, so reopening a thread
// doesn't start its CLI again. A failed fetch isn't kept, so the next `/` asks again.
const commandLists = new Map<string, Promise<AgentCommand[]>>();

/** The most command lists `savedCommands` keeps, the newest. */
const maxSavedLists = 30;

/**
 * The last command list each host, backend, and folder answered, kept on this computer, so a `/`
 * shows it at once, before this run of the app asks the CLI again.
 */
const savedCommands = stored<Record<string, AgentCommand[]>>(
  "parallax:commands",
  {},
  (raw, fallback) =>
    (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : fallback) as Record<
      string,
      AgentCommand[]
    >,
);

const commandsKeyOf = (hostId: string, backend: string, folder: string | undefined) =>
  `${hostId}/${backend}/${folder ?? ""}`;

/** The commands `agent/commands` lists for a thread on `backend`, once per host and folder. */
export function listCommands(
  hostId: string,
  backend: string,
  repo: string | undefined,
  runId: string | undefined,
): Promise<AgentCommand[]> {
  const key = commandsKeyOf(hostId, backend, runId ?? repo);
  let list = commandLists.get(key);
  if (!list) {
    list = window.parallax.request(hostId, "agent/commands", { backend, repo, runId }).then((r) => {
      if ("result" in r) {
        const { [key]: _, ...rest } = savedCommands.get();
        const kept = Object.entries(rest).slice(-(maxSavedLists - 1));
        savedCommands.set({ ...Object.fromEntries(kept), [key]: r.result.commands });
        return r.result.commands;
      }
      commandLists.delete(key);
      return [];
    });
    commandLists.set(key, list);
  }
  return list;
}

/** A row of the `/`, `@`, or `#` menu, under its `group`'s heading. */
interface MenuEntry {
  key: string;
  label: string;
  /** The label's color, such as a pull request's state. */
  labelColor?: string;
  description?: string;
  /** What the menu's footer says while the row is highlighted, such as a skill's whole description. */
  detail?: string;
  hint?: string;
  icon?: ReactNode;
  /** Where it comes from, at the row's end: a skill's plugin. */
  badge?: ReactNode;
  /** Where a thread is, in plain muted text at the row's end: its repository or other computer. */
  where?: ReactNode;
  /** Muted text at the row's end, such as how long ago a thread was prompted. */
  meta?: string;
  /** Its heading, in English, shown with `t`. */
  group:
    | "Controls"
    | "Commands and skills"
    | "Computers"
    | "Models"
    | "Threads"
    | "Files"
    | "Pull requests";
  /** Shown dimmed, and picking it does nothing. `detail` says why. */
  disabled?: boolean;
  pick: () => void;
}

/**
 * The host's threads for the `@` menu, best first. With nothing typed, its newest, as the sidebar
 * orders them. Otherwise those whose title starts with `query`, then has a word starting with it,
 * then contains it, then whose title and orchestrator hold every word of it, newest first within
 * each, then the ones `found` (`thread/search`, which reads their messages) that none of those
 * caught. Archived threads only show for a query, after the rest.
 */
export function rankThreads(
  state: ThreadsState,
  query: string,
  found: readonly string[],
): string[] {
  const q = query.trim().toLowerCase();
  const newest = (a: (typeof state.threads)[number], b: (typeof state.threads)[number]) =>
    Number(!!a.archived) - Number(!!b.archived) ||
    Date.parse(lastPrompt(b)) - Date.parse(lastPrompt(a));
  if (!q)
    return state.threads
      .filter((t) => !t.archived)
      .sort(newest)
      .map((t) => t.id);
  const words = q.split(/\s+/);
  const repoNames = new Map(state.repos.map((r) => [r.id, r.name.toLowerCase()]));
  const rank = (t: (typeof state.threads)[number]) => {
    const title = (state.titles[t.id] ?? t.title ?? "").toLowerCase();
    if (title.startsWith(q)) return 0;
    if (title.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q))) return 1;
    if (title.includes(q)) return 2;
    const both = `${title} ${repoNames.get(t.repo) ?? ""}`;
    return words.every((w) => both.includes(w)) ? 3 : 4;
  };
  const matched = state.threads
    .map((t) => ({ t, rank: rank(t) }))
    .filter((m) => m.rank < 4)
    .sort((a, b) => a.rank - b.rank || newest(a.t, b.t))
    .map((m) => m.t.id);
  return [...new Set([...matched, ...found])];
}

/** A prompt for Stop to put back: its text and attached threads, then its images once they load. */
export interface Unanswered {
  text: string;
  images: () => Promise<PromptImage[]>;
  threads?: readonly string[];
  mentions?: Mentions;
  /** Files it was sent with, other than its images. */
  files?: File[];
}

export interface ComposerProps {
  /** Whether this composer owns voice input in a split thread view. */
  voiceFocused?: boolean;
  /** Whether it starts a new thread, which only changes its hint. */
  newThread?: boolean;
  /** The repository's own defaults for a new thread, over Settings > Threads'. */
  repoDefaults?: RepoPrefs;
  /**
   * Sends the text, images, attached threads' run ids, and what else it names, with the chosen
   * run options (empty without `backend`). Resolves to an error message, which puts them back and shows in a
   * notification; `""` puts them back with no message. Absent: Send stays off.
   */
  onSend?: (
    text: string,
    options: RunOptions,
    images: PromptImage[],
    threads: string[],
    mentions?: Mentions,
  ) => Promise<string | undefined>;
  /** Sends as `onSend` does, for Cmd/Ctrl+Enter anywhere in the box: a new thread's background start. */
  onSendInBackground?: ComposerProps["onSend"];
  /** Cmd/Ctrl+Enter sends into the active turn instead of its queue. */
  onSteer?: ComposerProps["onSend"];
  /**
   * While set, an empty box shows Stop instead of Send. Resolves to an error message, which shows
   * in a notification.
   * Stop stays pending until the caller drops `onStop`, when the run stops. Esc in the box stops
   * too.
   */
  onStop?: () => Promise<string | undefined>;
  /**
   * While the run works: moves it to a newly picked Access now (`agent/setPermission`), rather
   * than with the next message. Where plxd can't, the pick still goes with the next message.
   */
  onPermission?: (permission: AgentPermission) => void;
  /** The run's latest prompt while nothing answers it yet, which a Stop that works puts back. */
  unanswered?: Unanswered;
  /** A sent message to put back in the box once, as Edit from here does. */
  restore?: Unanswered;
  /** Why sending is off right now, shown in place of the box's hint. */
  disabledReason?: string;
  /**
   * Why a send has to wait a moment, as while the Load Balancer checks. The box still takes text,
   * a send does nothing, and the send button says so.
   */
  sendWaits?: string;
  /** What floats over the box: the pills of what the thread needs or is doing (Pill.tsx). */
  top?: ReactNode;
  /** Where the thread runs, at the start of the line under the box. */
  tab?: ReactNode;
  /** What goes under the box, such as a new thread's account chooser. */
  footer?: ReactNode;
  /**
   * The backend the thread runs on: shows the model, effort, and access choices it can honor. A
   * new thread passes it only when plxd takes run options. Absent (or unknown): no choices, and
   * none are sent. A new thread's model of another provider starts it on that provider's
   * subscription.
   */
  backend?: string;
  /**
   * An open run's model, effort, access, context window, and fast mode (an unset one is the CLI's
   * default). They start from the run's, and only one that differs from it is sent. Another
   * provider's model moves the run to that provider's subscription: all of them go, with the
   * account.
   */
  started?: Pick<AgentRun, "model" | "effort" | "permission" | "contextWindow" | "fast">;
  /**
   * `backend`, and `started`'s model and effort, are ones the orchestrator hasn't moved to yet
   * (0112). plxd moves it only with a message that names none, so one that names any names all.
   */
  waiting?: boolean;
  /** Whether the host's plxd takes a context window and fast mode (`contextAndFast`). */
  contextAndFast?: boolean;
  /**
   * The host the thread runs on, whose provider instances and models it offers (`useCatalog`).
   * Absent: the built-in ones.
   */
  hostId?: string;
  /** Whether the host is connected, so usage is refreshed only while reachable. */
  connected?: boolean;
  /** The latest request measurements, scoped to the open run's provider and account. */
  requestUsage?: RequestUsage;
  /** The open thread's token and cost totals, which the ring's card shows. */
  threadUsage?: ThreadUsage;
  /** Told what the ring shows whenever it changes, for Thread details. */
  onUsage?: (usage: ComposerUsageData | undefined) => void;
  /** The account actually charged for an open run, including automatic key fallback. */
  accountId?: string;
  /** Instances the thread can't run on, by why, whose models it doesn't offer: those an open run
   * can't move to, or a new thread can't start on. */
  unavailable?: Partial<Record<Provider, string>>;
  /** Why the model, effort, and access can't change right now, which turns them off. */
  optionsDisabled?: string;
  /** The host's image caps (`promptImages`). Absent: adding an image just says it can't take them. */
  imageCaps?: ImageCaps;
  /**
   * What the host's `host/upload` takes (`fileUploads`, 0071, and `fileChunks`, 0074): the most
   * bytes a file can be, and the size of the pieces a file goes in, whose progress its chip shows.
   * With `hostId`, each file and image is saved on the host when the message sends, and the
   * message lists its path for the agent. Absent: a file that isn't an image stays a chip that
   * isn't sent.
   */
  uploadBytes?: UploadCaps;
  /**
   * The message goes to a Claude Remote Control session, which takes text only (PLX-1140): images
   * are refused with why, and text files go inside the message under their names, up to
   * `MAX_INLINE_BYTES` in all, instead of being saved on the host.
   */
  inlineFiles?: boolean;
  /**
   * Why Supervised's requests are denied instead of coming to the chat (0031): the host's plxd lacks
   * `approvals`, or the open run started without them. Absent: they come as approval cards.
   */
  manualDenied?: keyof typeof manualDenials;
  /** What the empty box says, in place of New thread's or a reply's hint. */
  placeholder?: string;
  /** Names the box, where more than one is on screen. */
  label?: string;
  /**
   * The orchestrator's permission mode, where plxd keeps one (0042): every run in the orchestrator
   * runs in it, so it shows in place of Access, and no permission is sent.
   */
  orchestratorMode?: OrchestratorPermission;
  /**
   * Text to add at the end of the box, which takes focus, such as a pull request's URL. Each new
   * value is added once.
   */
  insert?: string;
  /**
   * A message to start from, such as one of an orchestrator's suggestions. Each new object goes in
   * the box, which takes focus: in place of the last one while the user hasn't changed it, or else
   * after a blank line under what they typed.
   */
  suggest?: { text: string };
  /** Agent text to cite, added at the end of the box as a chip, which takes focus. Each new value is added once. */
  cite?: Citation;
  /** The thread's earlier prompts, oldest first, which Up and Down recall into an empty box. */
  history?: readonly string[];
  /**
   * Where the `/` and `@` menus' lists come from, on a plxd with `composerMenus`: the host, and
   * the thread's run or repo entry, whose folder they're read in. The commands are the CLI's that
   * the message goes to, fetched on the first `/` and kept while the app runs; the files need a run
   * or repo, and are fetched again on each new `@`. Absent: no menus.
   */
  menus?: { hostId: string; repo?: string; runId?: string };
  /**
   * The host's threads, on a plxd with `threadContext` (0047): `@` lists them above the files, and
   * a sidebar row dropped on the box attaches one, as a chip in the text. On a plxd with
   * `agentWork`, `@` also lists the other computers and their threads (0101), and with `models`,
   * the host's models (0110). Absent: none of it.
   */
  attach?: AttachThreads;
  /** What the box starts with, such as a reopened draft (PLX-788). Read once, as it mounts. */
  initial?: ComposerContents;
  /** Takes focus as it opens, once. */
  autoFocus?: boolean;
  /** Kept up to date with what the box holds, for its screen to save as a draft as it closes. */
  contents?: RefObject<ComposerContents | undefined>;
}

/** The box's width, in pixels, below which the usage ring gives its room to the text. */
const ringWidth = 480;

/**
 * The prompt box, the same on every screen (PLX-1771): one box with the text and its actions, a line
 * under it that says where the thread runs and on what, and pills floating over it for what
 * the thread needs. It formats Markdown as you type and sends it as
 * Markdown text; with Settings > Appearance > Chat's Rich text composer off, it shows the text as
 * typed. Enter sends and Shift+Enter starts a new line (a new item, in a list); in a code
 * block Enter adds a line and Cmd/Ctrl+Enter sends. With `onSteer`, that press steers the active
 * turn. With `onSendInBackground`, Cmd/Ctrl+Enter sends
 * through it, anywhere in the box. Settings > General's send shortcut can make Cmd/Ctrl+Enter
 * send and Enter a new line everywhere; Cmd/Ctrl+Shift+Enter then steers or sends in the
 * background. It grows with its text up to seven lines, then scrolls.
 * Pasted, dropped, and picked images sit above the text as thumbnails and go beside it (PLX-193).
 * A pasted one also takes its place in the text as a chip, sent as `[Image N]`. Other files sit
 * below it as chips. With `uploadBytes`, both go to the host, their
 * paths listed after the text (PLX-779, PLX-799).
 * In an empty box, Up and Down step through `history`, until the recalled prompt is edited.
 * With `menus`, `/` at the start of a word opens a menu of the composer's own commands and the
 * CLI's commands and skills, and `@` one of the thread's files, filtered as you type. Up and Down
 * move through it, Enter or Tab picks, and Esc closes it.
 * With `attach`, `@` also lists the host's threads above the files: its newest, or the best matches
 * for what's typed (`rankThreads`). Picking one, or dropping a sidebar row on the box, attaches it
 * as a chip in the text, sent as `@"Title"` (PLX-378). On a plxd with `agentWork` it lists the
 * account's other connected computers and their threads too (0101), which go out beside the threads.
 * On one with `modelMentions` it lists the models the host offers (0110), above the threads, whose
 * names may be typed with their spaces.
 * Under a `PullRequestsContext`, `#` lists the thread's pull requests, newest first. Picking one
 * puts it in the text as a chip, sent as its URL (PLX-1342).
 */
export function Composer({
  newThread,
  repoDefaults,
  voiceFocused = true,
  onSend,
  onSendInBackground,
  onSteer,
  onStop,
  onPermission,
  unanswered,
  restore,
  disabledReason,
  sendWaits,
  top,
  tab,
  footer,
  backend,
  started,
  waiting,
  contextAndFast,
  hostId: host,
  connected = false,
  requestUsage,
  threadUsage,
  onUsage,
  accountId,
  unavailable,
  optionsDisabled,
  imageCaps,
  uploadBytes,
  inlineFiles = false,
  manualDenied,
  placeholder: hint,
  label,
  orchestratorMode,
  insert,
  suggest,
  cite,
  history = [],
  menus,
  attach,
  initial,
  autoFocus,
  contents,
}: ComposerProps) {
  // The box as Markdown, kept on every edit.
  const [text, setText] = useState(initial?.text ?? "");
  const [stopping, setStopping] = useState(false);
  // Files that aren't images, shown as chips, and uploaded on send where the host takes them.
  const [files, setFiles] = useState<File[]>(initial?.files ?? []);
  const canUpload = !!host && !!uploadBytes && !inlineFiles;
  // Files go with the message: saved on the host, or inside the message.
  const sendsFiles = canUpload || inlineFiles;
  // While the files upload, before the message goes.
  const [uploading, setUploading] = useState(false);
  // The file going in pieces now, the share of it sent, and whether a piece failed.
  const [sending, setSending] = useState<{ file: File; share: number; failed?: boolean }>();
  const [images, setImages] = useState<PromptImage[]>(initial?.images ?? []);
  // While the pill stands in for the box, `inert` takes its focus.
  const voiceBusy = useRef(false);
  // The image shown large, kept by identity so images put back ahead of it don't change it.
  const [shown, setShown] = useState<PromptImage>();
  // Attached threads' run ids, as the text's thread chips have them, kept on every edit.
  const [threads, setThreads] = useState<string[]>(initial?.threads ?? []);
  // What the text's computer and remote thread chips name, kept on every edit, which `@` leaves out.
  const [named, setNamed] = useState<ReturnType<typeof mentionsIn>>({
    computers: [],
    remoteThreads: [],
    models: [],
  });
  // Why an image, file, or thread wasn't added, in a notification an add that takes clears.
  const setAttachError = (why?: string) =>
    why
      ? notify({ key: attachKey, tone: "error", title: t("Couldn't attach that"), body: why })
      : dismiss(attachKey);
  // Whether a sidebar row is dragged over the box, which outlines it.
  const [dropOver, setDropOver] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  // Which of `history` the box holds, unedited.
  const recalled = useRef<number>(undefined);
  const [pickedModel, setModel] = useState<Model>();
  const [pickedEffort, setEffort] = useState<AgentEffort>();
  const [pickedPermission, setPermission] = useState(initial?.permission);
  const [pickedContext, setContext] = useState<number>();
  const [pickedFast, setFast] = useState<boolean>();
  // A new thread's composer starts from Settings > General's defaults. An orchestrator
  // chat keeps its orchestrator's backend, so it doesn't.
  const defaults = { ...newThreadPrefs.use(), ...repoDefaults };
  const fresh = !started && !!newThread;
  // What `backend` can honor: another backend's pick falls back to its first model and `edit`.
  const catalog = useCatalog(host);
  const instanceOf = (id: string | undefined) => catalog.instances.find((i) => i.id === id);
  const run = instanceOf(backend);
  const runModels = catalog.models.filter((m) => m.provider === run?.id);
  // Instances turned off in Settings, but an open run's own, which it keeps.
  const blocked: Partial<Record<Provider, string>> = { ...unavailable };
  for (const i of catalog.instances)
    if (!i.enabled && !(started && i === run))
      blocked[i.id] ??= t("{{name}} is turned off in Settings > Providers.", { name: i.name });
  // Any instance whose models aren't unavailable: an open run moves to it, a new thread starts there.
  const choices = catalog.models.filter((m) => !blocked[m.provider]);
  // An open run's model, which may be one this list doesn't know, or the CLI's default.
  const startedModel =
    started &&
    run &&
    (catalog.known.find((m) => m.provider === run.id && m.id === started.model) ?? {
      id: started.model ?? "",
      name: started.model ?? t("Default model"),
      provider: run.id,
      contexts: [],
    });
  // A pick is kept by its instance and id, since the catalog's models are made again as it changes.
  const defaultModel = !fresh
    ? undefined
    : choices.find((m) => m.provider === defaults.model?.provider && m.id === defaults.model.id);
  const model =
    choices.find((m) => m.provider === pickedModel?.provider && m.id === pickedModel.id) ??
    startedModel ??
    defaultModel ??
    runModels.find((m) => choices.includes(m)) ??
    choices[0];
  // What the Load Balancer needs another computer to run: not `model`, which falls back to whatever
  // this computer has.
  const chosenProvider = pickedModel?.provider ?? defaults.model?.provider;
  // Where the message goes: the run's backend, or the instance that runs the picked model.
  const target = run && model && model.provider !== run.id ? model.provider : backend;
  const targetBackend = instanceOf(target);
  // Plan is legacy: listed only when Settings turns it on, or the thread already started in it.
  const { legacyPlan } = accessPrefs.use();
  const showsPlan = legacyPlan || started?.permission === "plan";
  // An orchestrator's mode isn't a choice here.
  const levelsOf = (i: Instance | undefined) =>
    orchestratorMode ? [] : (i?.permissions ?? []).filter((p) => p !== "plan" || showsPlan);
  const permissions = levelsOf(targetBackend);
  // A backend that maps no efforts (Cursor) gets none, and shows no effort menu.
  const efforts = targetBackend?.efforts !== false;
  const startedEffort = started?.effort ?? (fresh ? defaults.effort : "high");
  const startedPermission = started?.permission ?? (fresh ? defaults.permission : "edit");
  const effort = pickedEffort ?? startedEffort;
  const wanted = pickedPermission ?? startedPermission;
  const permission = permissions.includes(wanted) ? wanted : "edit";
  const providerName = (i: Instance) => (i.kind === "acp" ? i.name : kindOf(i.kind).name);
  // Picks a model. Its provider may lack the access level that's wanted, or have it again, so what
  // runs without asking changes too, maybe as the menu closes: a notice says so.
  const pickModel = (picked: Model) => {
    setModel(picked);
    const to = instanceOf(picked.provider);
    const has = levelsOf(to).includes(wanted);
    const level = has ? wanted : "edit";
    if (!to || orchestratorMode || level === permission) return;
    const provider = providerName(to);
    notify({
      key: accessKey,
      tone: has ? "info" : "attention",
      sticky: false,
      title: t("Access is now {{level}}", { level: t(accessOptions[level].label) }),
      body: has
        ? t("{{provider}} has the level you had before.", { provider })
        : t("{{provider}} doesn't have {{level}}.", {
            provider,
            level: t(accessOptions[wanted].label),
          }),
    });
  };
  // The model's context windows and fast mode, on a plxd that takes them. One the model doesn't
  // offer falls back to its default, and fast mode to off.
  const contexts = (contextAndFast && model?.contexts) || [];
  const startedContext =
    started?.contextWindow ?? (fresh ? defaults.context : startedModel?.contexts[0]);
  const wantedContext = pickedContext ?? startedContext;
  const context =
    wantedContext !== undefined && contexts.includes(wantedContext) ? wantedContext : contexts[0];
  const hasFast = !!contextAndFast && !!model?.fast;
  const startedFast = started?.fast ?? (fresh ? defaults.fast : false);
  const fast = hasFast && (pickedFast ?? startedFast);
  const account = { kind: "subscription", backend: target! } as const;
  // The open thread's usage, for the ring. Its latest request's measurements show only while its
  // provider, account, model, and context window are still picked.
  const usage = threadUsageOf({
    connected,
    backend: target,
    kind: targetBackend?.kind,
    accountId: target === backend ? (accountId ?? target) : target,
    usage:
      target === backend && model?.id === startedModel?.id && context === startedContext
        ? requestUsage
        : undefined,
    totals: threadUsage,
  });
  // As text, since `usage` is a new object on each render.
  const usageReport = JSON.stringify(usage ?? null);
  useEffect(
    () => onUsage?.((JSON.parse(usageReport) as ComposerUsageData | null) ?? undefined),
    [usageReport, onUsage],
  );
  let options: RunOptions = {};
  // A started run sends only what changed, unless the message goes to another instance.
  const all = waiting && (model !== startedModel || (efforts && effort !== startedEffort));
  if (run && started && target === backend)
    options = {
      ...(model?.id && (all || model !== startedModel) && { model: model.id }),
      ...(efforts && (all || effort !== startedEffort) && { effort }),
      ...(permission !== startedPermission && { permission }),
      ...(context !== undefined && context !== startedContext && { contextWindow: context }),
      ...(hasFast && fast !== startedFast && { fast }),
      ...(all && { account }),
    };
  else if (run)
    options = {
      ...(model?.id && { model: model.id }),
      ...(efforts && { effort }),
      permission,
      ...(context !== undefined && { contextWindow: context }),
      ...(hasFast && { fast }),
      ...((target !== backend || waiting) && { account }),
    };
  if (orchestratorMode) delete options.permission;
  // A Claude thread back from a break past its prompt cache: the next message compacts its context
  // first, unless Keep is picked (T3 Code's "When you return"). A minute clock keeps it current.
  // The run's own latest request, whichever model is picked now.
  const claudeUsage =
    connected && target === backend && run?.kind === "claude" ? requestUsage : undefined;
  const [now, setNow] = useState(Date.now);
  const lastAt = claudeUsage?.at;
  useEffect(() => {
    if (lastAt === undefined) return;
    // Current at once, too, such as after waking or reconnecting.
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [lastAt]);
  const stale = onStop ? undefined : staleContext(claudeUsage, now);
  const [keepHistory, setKeepHistory] = useState(false);
  // An open Claude or Codex thread compacts on `/compact`, which plxd runs (PLX-638).
  const compactable =
    !!onSend &&
    !disabledReason &&
    !onStop &&
    !!started &&
    target === backend &&
    (run?.kind === "claude" || run?.kind === "codex");
  const compactNow = async () => {
    const failed = await onSend!("/compact", options, [], []);
    if (failed) notify({ tone: "error", title: t("Couldn't compact the context"), body: failed });
  };
  // The `/`, `@`, and `#` menus: what's typed, the lists, and the highlighted row. Esc closes the
  // menu until what opened it goes.
  const [trigger, setTrigger] = useState<Trigger>();
  const [closedAt, setClosedAt] = useState<number>();
  // The row the arrows or the pointer moved to, undefined until they do.
  const [active, setActive] = useState<number>();
  // Each list with what it was fetched for, so a list for another backend or folder isn't shown.
  const [commands, setCommands] = useState<{ key: string; list: AgentCommand[] }>();
  const [paths, setPaths] = useState<{ key: string; list: string[] }>();
  const controls = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const pullRequests = useContext(PullRequestsContext);
  const { hostId, repo, runId } = menus ?? {};
  const folder = runId ?? repo ?? "";
  const commandsKey =
    hostId === undefined || target === undefined
      ? undefined
      : commandsKeyOf(hostId, target, folder);
  const pathsKey = hostId === undefined || !folder ? undefined : `${hostId}/${folder}`;
  // The list this computer last got shows at once (`savedCommands`), while the first `/` asks the
  // CLI again. Not before: listing commands starts the CLI.
  const saved = commandsKey === undefined ? undefined : savedCommands.get()[commandsKey];
  const wantsCommands = trigger?.kind === "/" && commandsKey !== undefined;
  const wantsPaths = trigger?.kind === "@" && pathsKey !== undefined;
  useEffect(() => {
    if (!wantsCommands || hostId === undefined || target === undefined) return;
    let live = true;
    void listCommands(hostId, target, repo, runId).then(
      (list) => live && setCommands({ key: commandsKey, list }),
    );
    return () => {
      live = false;
    };
  }, [wantsCommands, commandsKey, hostId, target, repo, runId]);
  // Each new `@` lists them again, so files the agent made show up; the last list shows meanwhile.
  const pathsAt = wantsPaths ? trigger.from : undefined;
  useEffect(() => {
    if (pathsAt === undefined || hostId === undefined || pathsKey === undefined) return;
    let live = true;
    void window.parallax
      .request(hostId, "repo/files", { repo, runId })
      .then((r) => live && setPaths({ key: pathsKey, list: "result" in r ? r.result.files : [] }));
    return () => {
      live = false;
    };
  }, [pathsAt, pathsKey, hostId, repo, runId]);
  const loadedCommands = commands && commands.key === commandsKey ? commands.list : saved;
  const loadedPaths = paths && paths.key === pathsKey ? paths.list : undefined;
  // The threads `thread/search` found by their messages for what's typed after `@`, and for what.
  const [searched, setSearched] = useState<{ query: string; ids: string[] }>();
  const threadHost = attach?.hostId;
  const search = trigger?.kind === "@" ? trigger.query.trim() : undefined;
  useEffect(() => {
    if (threadHost === undefined || !search) return;
    let live = true;
    void window.parallax.request(threadHost, "thread/search", { query: search }).then(
      (r) =>
        live &&
        setSearched({
          query: search,
          ids: "result" in r ? r.result.threads.map((t) => t.id) : [],
        }),
    );
    return () => {
      live = false;
    };
  }, [threadHost, search]);
  // Each new `@` asks the other computers once whether they take agent work, which a change in
  // Settings or on the computer itself shows after. The last answer shows meanwhile.
  const others = attach?.others;
  const othersKey = others
    ?.filter((o) => o.connected && o.capable)
    .map((o) => o.host.id)
    .join("\n");
  const workOn = agentWorkOn.use();
  const namingAt = trigger?.kind === "@" ? trigger.from : undefined;
  useEffect(() => {
    if (namingAt === undefined || !othersKey) return;
    for (const id of othersKey.split("\n")) void readAgentWork(id);
  }, [namingAt, othersKey]);
  // Models a message can name (0110): not in a Remote Control session, which has none of
  // Parallax's tools to run one with.
  const namesModels = !!attach?.models && !inlineFiles;
  const sentAs = useMemo(
    () => sentModels(namesModels ? catalog : undefined, named.models),
    [namesModels, catalog, named.models],
  );
  const overCap = (name: "computerRef" | "remoteThreadRef" | "modelRef") =>
    name === "modelRef"
      ? t("A message names at most {{max}} models.", { max: maxMentions })
      : `A message names at most ${maxMentions} computers and threads on them.`;
  // Takes chips past a message's caps out of the text, the last ones first, saying why.
  const keepMentionCap = () => {
    for (const name of ["computerRef", "remoteThreadRef", "modelRef"] as const) {
      let seen = 0;
      const tr = withoutNodes(editor.state, name, () => ++seen > maxMentions);
      if (!tr) continue;
      editor.view.dispatch(tr);
      setAttachError(overCap(name));
    }
  };
  // Puts one computer, remote thread, or model in the text where `@` was typed, up to its cap.
  const addMention = (
    name: "computerRef" | "remoteThreadRef" | "modelRef",
    attrs: Record<string, string>,
    at: Trigger,
  ) => {
    let seen = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === name) seen++;
    });
    const chain = editor.chain().focus();
    if (seen >= maxMentions) {
      setAttachError(overCap(name));
      chain.deleteRange(at).run();
      return;
    }
    setAttachError(undefined);
    chain
      .insertContentAt(at, [
        { type: name, attrs },
        { type: "text", text: " " },
      ])
      .run();
  };
  // Takes thread chips past the host's cap out of the text, the last ones first, saying why.
  const keepThreadCap = () => {
    const max = attach?.max ?? 0;
    let seen = 0;
    const tr = withoutNodes(editor.state, "threadRef", () => ++seen > max);
    if (!tr) return;
    editor.view.dispatch(tr);
    setAttachError(`A message takes at most ${max} attached threads.`);
  };

  // Puts threads in the text as chips, at `range` (the cursor by default), each once, up to the
  // host's cap, but never the open thread itself.
  const addThreads = (ids: readonly string[], range?: { from: number; to: number }) => {
    const had = threadsIn(editor.state.doc);
    const fresh = [...new Set(ids)].filter((id) => id !== attach?.self && !had.includes(id));
    const max = attach?.max ?? 0;
    const room = Math.max(0, max - had.length);
    setAttachError(
      fresh.length > room ? `A message takes at most ${max} attached threads.` : undefined,
    );
    // A space apart from a word just before them.
    const at = range?.from ?? editor.state.selection.from;
    const before = editor.state.doc.textBetween(Math.max(0, at - 1), at, undefined, "\ufffc");
    const chips = [
      ...(before && !/\s/.test(before) ? [{ type: "text", text: " " }] : []),
      ...fresh.slice(0, room).flatMap((runId) => [
        { type: "threadRef", attrs: { runId, title: lookOf(attach?.state, runId).title } },
        { type: "text", text: " " },
      ]),
    ];
    const chain = editor.chain().focus();
    if (fresh.length === 0 || room === 0) {
      if (range) chain.deleteRange(range).run();
      return;
    }
    (range ? chain.insertContentAt(range, chips) : chain.insertContent(chips)).run();
  };

  // Puts `text` where the trigger is, as typed text, which Markdown leaves alone.
  const replaceTrigger = (at: Trigger, text: string) =>
    editor
      .chain()
      .focus()
      .command(({ tr }) => !!tr.insertText(text, at.from, at.to))
      .run();
  // The composer's own controls, as commands where they're shown and can change, found by the class
  // each control's button (or the text in it) has, since their labels are translated.
  const openControl = (selector: string) =>
    controls.current?.querySelector(selector)?.closest("button")?.click();
  const own =
    !run || optionsDisabled
      ? []
      : [
          model && {
            name: "model",
            description: t("Pick the model"),
            icon: <Cpu />,
            act: () => openControl(".composer-model"),
          },
          efforts && {
            name: "effort",
            description: t("Set the reasoning effort"),
            icon: <Brain />,
            act: () => openControl(".composer-effort"),
          },
          efforts &&
            hasFast && {
              name: "fast",
              description: fast ? t("Turn fast mode off") : t("Turn fast mode on"),
              icon: <Zap />,
              act: () => setFast(!fast),
            },
          permissions.length > 1 && {
            name: "permissions",
            description: t("Choose what it may do without asking"),
            icon: <LockOpen />,
            // In the model's menu, on the level it has.
            act: () => {
              openControl(".composer-model");
              controls.current
                ?.querySelector<HTMLElement>('[data-access][aria-checked="true"]')
                ?.focus();
            },
          },
        ].filter((c) => !!c);
  let entries: MenuEntry[] = [];
  if (trigger?.kind === "/")
    entries = [
      ...byName(own, trigger.query, (c) => c.name).map((c): MenuEntry => ({
        key: `own:${c.name}`,
        label: `/${c.name}`,
        description: c.description,
        detail: c.description,
        icon: c.icon,
        group: msg("Controls"),
        pick: () => {
          replaceTrigger(trigger, "");
          c.act();
        },
      })),
      ...byName(
        (loadedCommands ?? []).filter((c) => !ownCommands.has(c.name)),
        trigger.query,
        (c) => c.name,
      ).map((c, i): MenuEntry => {
        // A plugin's skill, `plugin:name`, shows its plugin as a badge.
        const at = c.name.lastIndexOf(":");
        return {
          // Two scopes can each have a skill of the same name.
          key: `${i}:${c.text}`,
          label: `${c.text[0]}${c.name.slice(at + 1)}`,
          description: c.description,
          detail: c.description,
          hint: c.argumentHint,
          icon: <SquareSlash />,
          badge: at > 0 ? c.name.slice(0, at) : undefined,
          group: msg("Commands and skills"),
          pick: () => replaceTrigger(trigger, `${c.text} `),
        };
      }),
    ];
  else if (trigger?.kind === "@") {
    const ids = attach
      ? rankThreads(
          attach.state,
          trigger.query,
          searched && searched.query === search ? searched.ids : [],
        ).filter((id) => id !== attach.self && !threads.includes(id))
      : [];
    const threadRows = ids.slice(0, maxThreadRows).map((id): MenuEntry => {
      const look = lookOf(attach?.state, id);
      const thread = attach?.state.threads.find((t) => t.id === id);
      const repo = attach?.state.repos.find((r) => r.id === thread?.repo);
      return {
        key: `thread:${id}`,
        label: look.title,
        icon: <look.Logo aria-hidden />,
        where: repo && !repo.scratch && (
          <>
            <RepoIcon repo={repo} />
            {repo.name}
          </>
        ),
        detail: repo?.path,
        meta: look.age,
        group: msg("Threads"),
        pick: () => addThreads([id], trigger),
      };
    });
    const listed = (others ?? []).filter((o) => o.connected);
    const computerRows = byName(listed, trigger.query, (o) => o.host.name)
      .filter((o) => !named.computers.includes(o.relayId))
      .map((o): MenuEntry => {
        const on = workOn[o.host.id];
        const why = !o.capable
          ? t("Needs a newer plxd")
          : on === undefined
            ? t("Checking…")
            : on
              ? undefined
              : t("Agents can't work here");
        return {
          key: `computer:${o.relayId}`,
          label: o.host.name,
          description: why,
          detail: !o.capable
            ? t("{{name}}'s plxd is too old to take work from your other computers.", {
                name: o.host.name,
              })
            : why && on === false
              ? t("Turn on {{name}} under Agents can work here, in Settings > Connections.", {
                  name: o.host.name,
                })
              : undefined,
          icon: hostIcon(o.host),
          group: msg("Computers"),
          disabled: !!why,
          pick: () =>
            addMention("computerRef", { computer: o.relayId, name: o.host.name }, trigger),
        };
      });
    const modelRows = (namesModels ? modelsFor(catalog, trigger.query) : []).map((m): MenuEntry => {
      const Logo = logoOf(instanceOf(m.provider)!);
      return {
        key: `model:${m.provider}/${m.id}`,
        label: m.name,
        icon: <Logo aria-hidden />,
        where: accountFor(catalog, m),
        detail: t("The agent hands {{model}} its part of the work and brings back the result.", {
          model: m.name,
        }),
        group: msg("Models"),
        pick: () =>
          addMention(
            "modelRef",
            { ...nameModel(catalog, m, mentionsIn(editor.state.doc).models) },
            trigger,
          ),
      };
    });
    // Only the state the app holds, so typing asks no computer anything.
    const remoteThreads = listed
      .filter((o) => workOn[o.host.id] && o.capable)
      .flatMap((o) =>
        rankThreads(o.state, trigger.query, [])
          .filter((id) => !named.remoteThreads.some((t) => t.runId === id))
          .map((id) => ({ o, id, thread: o.state.threads.find((t) => t.id === id)! })),
      )
      .sort((a, b) => Date.parse(lastPrompt(b.thread)) - Date.parse(lastPrompt(a.thread)));
    const remoteRows = remoteThreads.slice(0, maxThreadRows).map(({ o, id }): MenuEntry => {
      const look = lookOf(o.state, id);
      return {
        key: `remote:${o.relayId}/${id}`,
        label: look.title,
        icon: <look.Logo aria-hidden />,
        where: (
          <>
            {hostIcon(o.host)}
            {o.host.name}
          </>
        ),
        meta: look.age,
        group: msg("Threads"),
        pick: () =>
          addMention(
            "remoteThreadRef",
            { computer: o.relayId, runId: id, title: look.title.slice(0, 80) },
            trigger,
          ),
      };
    });
    const fileRows = matchPaths(loadedPaths ?? [], trigger.query).map((path): MenuEntry => {
      const slash = path.lastIndexOf("/");
      return {
        key: path,
        label: path.slice(slash + 1),
        description: slash > 0 ? path.slice(0, slash) : undefined,
        detail: path,
        icon: fileIcon(path),
        group: msg("Files"),
        pick: () => replaceTrigger(trigger, `@${path} `),
      };
    });
    // Threads here, then on other computers, under one heading.
    entries = [...computerRows, ...modelRows, ...threadRows, ...remoteRows, ...fileRows];
  } else if (trigger?.kind === "#") {
    const title = (url: string) => pullRequests?.get(url)?.pr?.title ?? "";
    entries = byName(
      [...(pullRequests?.urls ?? [])].reverse(),
      trigger.query,
      (url) => `${numberOf(url)} ${title(url)}`,
    ).map((url): MenuEntry => ({
      key: url,
      label: `#${numberOf(url)}`,
      labelColor: lookOfPr(pullRequests?.get(url)?.pr).color,
      description: title(url),
      detail: title(url) || url,
      icon: <GitHubLogo />,
      group: msg("Pull requests"),
      pick: () => replaceTrigger(trigger, `${url} `),
    }));
  }
  // What the menu still waits for, shown as a row of its own.
  const loading =
    (wantsCommands && !loadedCommands && t("Loading commands…")) ||
    (wantsPaths && !loadedPaths && t("Loading files…")) ||
    undefined;
  const menuOpen =
    !!menus && !!trigger && trigger.from !== closedAt && (entries.length > 0 || !!loading);
  // A space after an `@` may just be the sentence going on, as in "thanks @claude ", so no row is
  // highlighted and Enter sends, until the arrows pick one.
  const waits = trigger?.kind === "@" && /\s$/.test(trigger.query) && active === undefined;
  const highlighted = waits ? -1 : Math.min(active ?? 0, entries.length - 1);
  // Opens below the box when a tall prompt leaves no room for it above (its list, footer, and margin).
  const box = useRef<HTMLDivElement>(null);
  // Set directly, as a render would be for nothing: what arrives from now on opens its room.
  useEffect(() => {
    box.current?.setAttribute("data-settled", "");
  }, []);
  // Narrow, as in a small window or a split's tile, the usage ring gives its room to the text.
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const form = box.current;
    if (!form) return;
    // Unlaid out, as in tests, it's 0 wide: not narrow.
    const measure = () => setNarrow(form.offsetWidth > 0 && form.offsetWidth < ringWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(form);
    return () => observer.disconnect();
  }, []);
  // The text's area, whose editor `ScrollThumb` scrolls.
  const textArea = useRef<HTMLDivElement>(null);
  const editorDom = useCallback(
    () => textArea.current?.querySelector<HTMLElement>(".composer-input"),
    [],
  );
  // One line of text shares its row with the actions. An attachment or a second line gives the text
  // the box's full width, over the actions (index.css). It stays there until the box is empty: text
  // that wraps in the row can fit one line at full width, so going back sooner would flicker.
  const [stacked, setStacked] = useState(false);
  const attached = images.length > 0 || files.length > 0;
  if (!stacked && (attached || text.includes("\n"))) setStacked(true);
  if (stacked && !attached && !text) setStacked(false);
  const stackIfWrapped = useCallback(() => {
    const input = editorDom();
    // Unlaid out, as in tests, it's 0 tall.
    if (!input?.offsetHeight) return;
    const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(input);
    const height = input.offsetHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
    // Between one line and two, as a heading's one line is taller.
    if (height > 1.5 * parseFloat(lineHeight)) setStacked(true);
  }, [editorDom]);
  // Before the wrapped line paints.
  useLayoutEffect(() => {
    if (!stacked && text) stackIfWrapped();
  }, [stacked, text, stackIfWrapped]);
  // The text's area follows the editor's height in a transition (index.css), as `auto` can't ease.
  useLayoutEffect(() => {
    const area = textArea.current;
    const input = editorDom();
    if (!area || !input) return;
    const observer = new ResizeObserver(() => {
      if (input.offsetHeight > 0) area.style.height = `${input.offsetHeight}px`;
      // A narrower box wraps the text too.
      stackIfWrapped();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [editorDom, stackIfWrapped]);
  const showMenu = useCallback((el: HTMLDivElement | null) => el?.showPopover(), []);
  const menuList = useRef<HTMLDivElement>(null);
  const menuDom = useCallback(() => menuList.current, []);
  const [menuBelow, setMenuBelow] = useState(false);
  useLayoutEffect(() => {
    if (menuOpen) setMenuBelow(box.current!.getBoundingClientRect().top < 360);
  });
  useEffect(() => {
    document.getElementById(`${menuId}-${highlighted}`)?.scrollIntoView?.({ block: "nearest" });
  }, [menuId, highlighted, menuOpen]);

  // The run stopped (or never ran), so a later run's Stop starts fresh.
  if (stopping && !onStop) setStopping(false);
  const empty = text.trim() === "" && images.length === 0 && (!sendsFiles || files.length === 0);
  const showStop = !!onStop && !disabledReason && empty;

  // Adds pasted, dropped, or picked files: images as thumbnails, anything else as a chip.
  const addFiles = async (added: File[]): Promise<PromptImage[]> => {
    const isImage = (f: File) => f.type.startsWith("image/");
    if (inlineFiles) {
      // Only text, which is read now so a file that can't go is refused as it's added.
      let room = MAX_INLINE_BYTES - files.reduce((total, f) => total + f.size, 0);
      const taken: File[] = [];
      let why = added.some(isImage) ? t(IMAGES_REFUSED) : undefined;
      for (const file of added.filter((f) => !isImage(f))) {
        const read = await readTextFile(file, room);
        if ("error" in read) why ??= read.error;
        else {
          taken.push(file);
          room -= file.size;
        }
      }
      setFiles((all) => [...all, ...taken]);
      setAttachError(why);
      return [];
    }
    const others = added.filter((f) => !isImage(f));
    const fits = (f: File) => !host || !uploadBytes || f.size <= uploadBytes.maxBytes;
    setFiles((all) => [...all, ...others.filter(fits)]);
    const tooLarge = others.find((f) => !fits(f));
    const picked = added.filter(isImage);
    setAttachError(
      tooLarge &&
        t("{{name}} is larger than {{size}}, the most a file can be.", {
          name: tooLarge.name,
          size: sizeOf(uploadBytes!.maxBytes),
        }),
    );
    if (picked.length === 0) return [];
    if (!imageCaps) {
      setAttachError(t("This host's plxd can't take images."));
      return [];
    }
    const { maxImages } = imageCaps;
    const room = Math.max(0, maxImages - images.length);
    const share = imageShare(imageCaps);
    const read = await Promise.all(picked.slice(0, room).map((f) => readImage(f, share)));
    const errors = read.filter((r) => typeof r === "string");
    if (picked.length > room)
      errors.push(
        t("A message takes at most {{count}} images.", {
          count: maxImages,
          defaultValue_one: "A message takes at most {{count}} image.",
        }),
      );
    setAttachError(errors[0]);
    const ok = read.filter((r) => typeof r !== "string");
    setImages((all) => [...all, ...ok].slice(0, maxImages));
    return ok;
  };

  // Removes image `i`, and its place in the text unless the same image is attached again.
  const removeImage = (i: number) => {
    const key = imageKey(images[i]!);
    const left = images.filter((_, j) => j !== i);
    setImages(left);
    if (left.some((image) => imageKey(image) === key)) return;
    const tr = withoutNodes(editor.state, "imageRef", (node) => node.attrs["key"] === key);
    if (tr) editor.view.dispatch(tr);
  };
  // Each image's name in the sent text, by its number among the images.
  const imageName = (key: string) => {
    const i = images.findIndex((image) => imageKey(image) === key);
    return i < 0 ? undefined : `Image ${i + 1}`;
  };

  const submit = async (background = false, steer = false) => {
    if (!canSend || voiceBusy.current) return;
    const sent = editor.getJSON();
    const sentFiles = sendsFiles ? files : [];
    const sentImages = images;
    // Only the host's own, never the open thread: undo can bring back a chip from before the box
    // changed computer, and a paste can bring the open thread's own.
    const sentThreads = threads.filter(
      (id) => id !== attach?.self && attach?.state.threads.some((t) => t.id === id),
    );
    // Without the space a chip leaves after itself at the end.
    const { doc } = editor.state;
    const textWith = (models: SentModels) =>
      toMarkdown(doc, { imageName, models }).replace(/\s+$/, "");
    // Adds the files below to it.
    let withAdded = (text: string) => text;
    // Only computers this box lists: undo or a draft can bring back one it no longer does.
    const naming = mentionsIn(doc);
    const lists = (relayId: string) => !!others?.some((o) => o.relayId === relayId);
    const computers = naming.computers.filter(lists).slice(0, maxMentions);
    const remoteThreads = naming.remoteThreads
      .filter((t) => lists(t.computer))
      .slice(0, maxMentions);
    // As this host runs them, and none it can't, whose name goes as text.
    const sending = sentModels(namesModels ? catalog : undefined, naming.models);
    const models = refsOf(sending);
    const movedTo: Mentions["movedTo"] =
      newThread && naming.models.length > 0
        ? (there) => {
            const moved = sentModels(there, naming.models);
            return { text: withAdded(textWith(moved)), models: refsOf(moved) };
          }
        : undefined;
    const mentioned: [] | [Mentions] =
      computers.length + remoteThreads.length + models.length > 0 || movedTo
        ? [
            {
              computers,
              remoteThreads,
              ...(models.length > 0 && { models }),
              ...(movedTo && { movedTo }),
            },
          ]
        : [];
    // Images too, so the agent has each as a file as well as seeing it (PLX-799).
    const uploads = canUpload
      ? [...sentFiles, ...sentImages.map((image, i) => encodedImage(image, i + 1))]
      : [];
    if (uploads.length > 0) {
      // Nothing typed meanwhile, which the box clears once they're saved.
      setUploading(true);
      editor.setEditable(false);
      const paths = await uploadFiles(host!, uploads, uploadBytes?.chunkBytes, (file, share) =>
        setSending({ file, share }),
      ).catch((error: unknown) =>
        t("A file couldn't be read: {{error}}", { error: String(error) }),
      );
      if (!editor.isDestroyed) editor.setEditable(true);
      setUploading(false);
      // A file that stopped partway keeps its bar, marked failed (PLX-835).
      setSending((s) =>
        typeof paths === "string" && s && s.share < 1 ? { ...s, failed: true } : undefined,
      );
      if (typeof paths === "string")
        return notify({ tone: "error", title: t("Couldn't upload the files"), body: paths });
      withAdded = (text) => withFiles(text, paths);
    }
    if (inlineFiles && sentFiles.length > 0) {
      const read = await Promise.all(sentFiles.map((f) => readTextFile(f)));
      const failed = read.find((r) => "error" in r);
      if (failed && "error" in failed)
        return notify({ tone: "error", title: t("Couldn't attach the files"), body: failed.error });
      const texts = read.map((r) => ("text" in r ? r.text : ""));
      withAdded = (text) =>
        withInlineFiles(
          text,
          sentFiles.map((f, i) => ({ name: f.name, text: texts[i]! })),
        );
    }
    const sentText = withAdded(textWith(sending));
    editor.commands.clearContent();
    // Only what's sent: images added during an upload stay.
    setImages((all) => all.filter((i) => !sentImages.includes(i)));
    setAttachError(undefined);
    // Compacting first, the message queues behind `/compact` as any message sent mid-turn does.
    const compactFirst =
      stale !== undefined &&
      !keepHistory &&
      !steer &&
      !background &&
      !/^\/compact(?:\s|$)/i.test(sentText);
    const failed =
      (compactFirst ? await onSend!("/compact", options, [], []) : undefined) ??
      (await (steer ? onSteer! : background ? onSendInBackground! : onSend)(
        sentText,
        options,
        sentImages,
        sentThreads,
        ...mentioned,
      ));
    if (failed === undefined) {
      setKeepHistory(false);
      setFiles((all) => all.filter((f) => !sentFiles.includes(f)));
      void countSentPrompt();
    } else if (!editor.isDestroyed) {
      // Put it back ahead of anything typed or added while it was in flight.
      const typed = editor.isEmpty ? [] : (editor.getJSON().content ?? []);
      editor.commands.setContent({ ...sent, content: [...(sent.content ?? []), ...typed] });
      keepThreadCap();
      keepMentionCap();
      setImages((added) => [...sentImages, ...added].slice(0, imageCaps?.maxImages));
      if (failed) notify({ tone: "error", title: t("Couldn't send the message"), body: failed });
    }
  };

  const stop = async () => {
    const back = unanswered;
    setStopping(true);
    const failed = await onStop?.();
    if (failed) {
      setStopping(false);
      notify({ tone: "error", title: t("Couldn't stop the thread"), body: failed });
    } else if (back) putBack(back);
  };

  /** Puts a sent message back in the box, with what it attached. */
  const putBack = (back: Unanswered) => {
    if (editor.isDestroyed) return;
    // Back ahead of anything typed meanwhile, as plain lines: they send as the same Markdown.
    // ponytail: its formatting shows as typed Markdown, until the box parses Markdown.
    editor.commands.focus("start");
    editor.view.pasteText(editor.isEmpty ? back.text : `${back.text}\n`);
    if (attach && back.threads?.length) {
      // Each thread the text names as `@"Title"` becomes its chip again, and any it doesn't
      // name goes in at the cursor.
      const titled = new Map(
        back.threads.map((runId) => {
          const title = lookOf(attach.state, runId).title;
          return [title, { node: "threadRef", attrs: { runId, title } }];
        }),
      );
      const tr = chipsIn(editor.state, titled);
      if (tr) editor.view.dispatch(tr);
      const named = threadsIn(editor.state.doc);
      addThreads(back.threads.filter((id) => !named.includes(id)));
      keepThreadCap();
    }
    // Each computer, remote thread, and model the text names becomes its chip again.
    const named: [string, { node: string; attrs: Record<string, string> }][] = (
      back.mentions?.remoteThreads ?? []
    ).map(({ computer, runId, title }) => [
      title,
      { node: "remoteThreadRef", attrs: { computer, runId, title } },
    ]);
    for (const computer of back.mentions?.computers ?? []) {
      const name = others?.find((o) => o.relayId === computer)?.host.name;
      if (name) named.push([name, { node: "computerRef", attrs: { computer, name } }]);
    }
    for (const { backend, model, name } of back.mentions?.models ?? []) {
      const kind = instanceOf(backend)?.kind ?? "";
      named.push([name, { node: "modelRef", attrs: { backend, model, name, kind } }]);
    }
    const tr = chipsIn(editor.state, new Map(named));
    if (tr) editor.view.dispatch(tr);
    if (back.files?.length) setFiles((added) => [...back.files!, ...added]);
    void back
      .images()
      .then((images) => setImages((added) => [...images, ...added].slice(0, imageCaps?.maxImages)));
  };

  const placeholder =
    disabledReason ??
    hint ??
    (newThread
      ? t("Build a feature, fix a bug, paste an image, use /skills, @files or threads")
      : t("Reply, add detail, or steer what it does next"));
  // A known /skill, an @ naming one of the thread's files, or the URL of one of its pull requests
  // becomes a chip.
  const known = (token: string) =>
    token[0] === "/"
      ? !!loadedCommands?.some((c) => c.text === token)
      : token[0] === "@"
        ? !!loadedPaths?.includes(token.slice(1))
        : !!pullRequests?.urls.includes(token);
  // Its props are read again on every render, so its handlers see this render's state.
  const editor: Editor = useEditor({
    extensions,
    content: initial?.doc,
    // Pasted text arrives as typed, never reformatted.
    enablePasteRules: false,
    // Its stylesheet is in index.css: the <style> it would write, the hosted client's CSP refuses.
    injectCSS: false,
    onUpdate: ({ editor, transaction }) => {
      if (!transaction.getMeta("recall")) recalled.current = undefined;
      setText(toMarkdown(editor.state.doc, { imageName }));
      const ids = threadsIn(editor.state.doc);
      setThreads(ids);
      // A paste can bring more threads than a message takes.
      if (attach && ids.length > attach.max) keepThreadCap();
      setNamed(mentionsIn(editor.state.doc));
      keepMentionCap();
      const mentions = tokensIn(editor.state, known);
      if (mentions) editor.view.dispatch(mentions);
    },
    onSelectionUpdate: ({ editor }) => {
      const at = triggerAt(editor, (query) => namesModels && typingModel(catalog, query));
      setTrigger(at);
      setActive(undefined);
      if (!at) setClosedAt(undefined);
    },
    editorProps: {
      // All of them, since these replace Tiptap's own (its role too) once props change.
      attributes: {
        id: "composer-input",
        role: "textbox",
        "aria-label": label ?? t("Message"),
        "aria-multiline": "true",
        "aria-placeholder": placeholder,
        "aria-autocomplete": "list",
        "aria-expanded": String(menuOpen),
        ...(menuOpen &&
          entries.length > 0 && {
            "aria-controls": menuId,
            ...(highlighted >= 0 && { "aria-activedescendant": `${menuId}-${highlighted}` }),
          }),
        class: "composer-input markdown block overflow-y-auto focus-visible:outline-none",
      },
      // With Settings > Appearance > Chat's Rich text composer off, typed text goes in as it is,
      // ahead of the rules that format its Markdown, and is sent the same (PLX-1519).
      handleTextInput: (view, _from, _to, _text, insert) => {
        if (chatPrefs.get().richComposer) return false;
        view.dispatch(insert());
        return true;
      },
      handleKeyDown: (view, event): boolean => {
        // With Rich text composer off, the editor's formatting shortcuts do nothing: this runs
        // ahead of their keymaps.
        if (!chatPrefs.get().richComposer && formats(event)) return true;
        const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
        const picks = event.key === "Enter" || event.key === "Tab";
        if (menuOpen && plain && !event.isComposing && !(waits && picks)) {
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (event.key === "Escape") setClosedAt(trigger.from);
          // Only a loading row: the keys do what they do without a menu.
          else if (entries.length === 0) return false;
          else if (step && waits) setActive(step > 0 ? 0 : entries.length - 1);
          else if (step) setActive((highlighted + step + entries.length) % entries.length);
          else if (picks) {
            if (!entries[highlighted]!.disabled) entries[highlighted]!.pick();
          } else return false;
          return true;
        }
        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain) {
          const at = recalled.current;
          if (at === undefined && !(event.key === "ArrowUp" && editor.isEmpty && history.length))
            return false;
          // Up stops at the oldest, and Down past the newest empties the box.
          const next = Math.max(0, (at ?? history.length) + (event.key === "ArrowUp" ? -1 : 1));
          recalled.current = next < history.length ? next : undefined;
          // A paragraph a line, as pasted text is, with the cursor at its end.
          const lines = (history[next] ?? "").split("\n").map((line) => ({
            type: "paragraph",
            ...(line && { content: [{ type: "text", text: line }] }),
          }));
          editor
            .chain()
            .setMeta("recall", true)
            .setContent(next < history.length ? { type: "doc", content: lines } : "")
            .focus("end")
            .run();
          return true;
        }
        // A held Esc stops nothing: it may have just closed a popup.
        if (
          event.key === "Escape" &&
          showStop &&
          !stopping &&
          !event.isComposing &&
          !event.repeat
        ) {
          void stop();
          return true;
        }
        if (event.key !== "Enter" || event.isComposing) return false;
        const inCode = editor.isActive("codeBlock");
        const mod = event.metaKey || event.ctrlKey;
        // Settings > General: Cmd/Ctrl+Enter sends and Enter is a new line. Its background start
        // and steer then take Cmd/Ctrl+Shift+Enter.
        const modEnter = behaviorPrefs.get().sendKey === "modEnter";
        const alt = mod && (!modEnter || event.shiftKey);
        if (inCode || modEnter ? mod : !event.shiftKey) {
          // A held Enter sends once: it may have just answered a question.
          if (!event.repeat) void submit(!!onSendInBackground && alt, !!onSteer && alt);
          return true;
        }
        // Shift+Enter does what Enter does in other editors: a new line, list item, or line of
        // code, or out of an empty list item. A line of just ``` or ```lang starts a code block,
        // as ``` and a space does, while the box formats Markdown.
        return (
          (event.shiftKey || modEnter) &&
          editor.commands.first(({ commands }) => [
            () => commands.newlineInCode(),
            ({ state }) => {
              const { $from } = state.selection;
              const fence = /^```([a-z]*)$/.exec($from.parent.textContent);
              return (
                !!fence &&
                chatPrefs.get().richComposer &&
                commands.deleteRange({ from: $from.start(), to: $from.end() }) &&
                commands.setCodeBlock(fence[1] ? { language: fence[1] } : undefined)
              );
            },
            () => commands.splitListItem("listItem"),
            () => commands.splitListItem("taskItem"),
            () => commands.liftEmptyBlock(),
            () => commands.splitBlock(),
          ])
        );
      },
      // Paste takes files (a screenshot, a copied image) above the text, with a chip for each
      // image where it was pasted, so a copied file's name or an image's URL never lands in it.
      // What was copied from the box itself pastes as it was, chips and formatting included. Text copied from an app (Office, Notes, a web page)
      // can carry a picture of itself too: when its HTML has text of its own, it's text. Text is
      // plain only, so nothing brings in its source's styling. HTML with no text beside it falls
      // through to the editor, which reads its formatting; with Settings > Appearance > Chat's
      // Rich text composer off, it goes in as its text instead (PLX-1519).
      handleDOMEvents: {
        paste: (view, event) => {
          const data = event.clipboardData;
          const html = data?.getData("text/html");
          const text =
            data?.getData("text/plain") ||
            (html && !chatPrefs.get().richComposer ? htmlText(html, view.state.schema) : "");
          // Chips copied or cut from a box like this one: the editor reads its own HTML back, so
          // they stay chips. Only the box's own chips are marked, so a copy from another editor
          // (Linear's, with its links) still pastes as its plain text.
          if (html?.includes("data-plx-chip")) return false;
          let files = [...(data?.files ?? [])];
          if (files.length > 0 && text && html && hasText(html)) files = [];
          if (files.length === 0 && !text) return false;
          event.preventDefault();
          if (files.length > 0)
            // Each pasted image also takes its place in the text, where it was pasted.
            void addFiles(files).then((added) => {
              if (added.length === 0 || editor.isDestroyed) return;
              editor
                .chain()
                .focus()
                .insertContent(
                  added.flatMap((image) => [
                    { type: "imageRef", attrs: { key: imageKey(image) } },
                    { type: "text", text: " " },
                  ]),
                )
                .run();
            });
          else view.pasteText(text!);
          return true;
        },
      },
      // Copy and cut give the selection's Markdown as its text, so pasting it back sends the same,
      // an image chip named as it's sent.
      // Within one line or code block, that's just its text (with any inline Markdown), not the
      // block's markers or fences.
      clipboardTextSerializer: (slice, view) => {
        const { selection, schema } = view.state;
        const { $from, $to } = selection;
        const content =
          $from.sameParent($to) && $from.parent.isTextblock
            ? schema.nodes["paragraph"]!.create(
                null,
                $from.parent.slice($from.parentOffset, $to.parentOffset).content,
              )
            : slice.content;
        return toMarkdown(schema.topNodeType.create(null, content), { imageName });
      },
      // A copied image chip carries its image, so the prompt pastes whole into another box.
      transformCopied: (slice) =>
        new Slice(
          mapImageRefs(slice.content, (node) => {
            const image = images.find((i) => imageKey(i) === node.attrs["key"]);
            return image ? node.type.create({ ...node.attrs, src: imageUrl(image) }) : node;
          }),
          slice.openStart,
          slice.openEnd,
        ),
      // A pasted image chip whose image isn't attached here brings it, as long as it's one plxd
      // takes and there's room for it; one already here is the same image again.
      transformPasted: (slice) => {
        const added: PromptImage[] = [];
        let refused: string | undefined;
        const content = mapImageRefs(slice.content, (node) => {
          const here = images.find((i) => imageKey(i) === node.attrs["key"]);
          const carried = imageFromUrl((node.attrs["src"] as string | null) ?? "");
          const image =
            here ??
            (carried && [...images, ...added].find((i) => i.data === carried.data)) ??
            carried;
          if (!image) return node.type.create({ key: node.attrs["key"], src: null });
          if (image === carried && !added.includes(carried)) {
            // As an added file is: an even share of the total cap each.
            const why = inlineFiles
              ? t(IMAGES_REFUSED)
              : !imageCaps
                ? t("This host's plxd can't take images.")
                : images.length + added.length >= imageCaps.maxImages
                  ? t("A message takes at most {{count}} images.", {
                      count: imageCaps.maxImages,
                      defaultValue_one: "A message takes at most {{count}} image.",
                    })
                  : carried.data.length > imageShare(imageCaps)
                    ? t("That image is too large to send.")
                    : undefined;
            if (why) {
              refused = why;
              return null;
            }
            added.push(carried);
          }
          return node.type.create({ key: imageKey(image), src: null });
        });
        if (added.length > 0) setImages((all) => [...all, ...added]);
        if (refused || added.length > 0) setAttachError(refused);
        return new Slice(content, slice.openStart, slice.openEnd);
      },
      // Pasted lines are lines, as typed ones are: a paragraph each, blank ones kept.
      clipboardTextParser: (text, _context, _plain, view) => {
        const { schema } = view.state;
        const lines = text
          .split(/\r\n?|\n/)
          .map((line) => schema.nodes["paragraph"]!.create(null, line ? schema.text(line) : null));
        return new Slice(Fragment.from(lines), 1, 1);
      },
    },
  });

  // Empty while a send uploads its files, since what the box shows is on its way.
  useEffect(() => {
    if (!contents) return;
    contents.current = uploading
      ? { text: "", doc: { type: "doc" }, images: [], files: [], threads: [] }
      : {
          text,
          doc: editor.getJSON(),
          images,
          files,
          threads,
          ...(newThread && { permission: pickedPermission, provider: chosenProvider }),
        };
  }, [
    contents,
    editor,
    text,
    images,
    files,
    threads,
    uploading,
    newThread,
    pickedPermission,
    chosenProvider,
  ]);

  // What a reopened draft's text names, before any edit.
  useEffect(() => setNamed(mentionsIn(editor.state.doc)), [editor]);

  // A draft New Thread reopens or seeds goes on where its text ends.
  const startsFocused = useRef(autoFocus || (newThread && !!initial));
  useEffect(() => {
    if (startsFocused.current) editor.commands.focus("end");
  }, [editor]);

  // Run ids are the host's own, so attached threads don't follow a New Thread draft to another
  // computer.
  const threadsHost = useRef(host);
  useEffect(() => {
    if (threadsHost.current === host) return;
    threadsHost.current = host;
    // Not an undo step, so undo can't bring another computer's threads back.
    const tr = withoutNodes(editor.state, "threadRef", () => true);
    if (tr) editor.view.dispatch(tr);
    // A computer can't be named from itself.
    for (const name of ["computerRef", "remoteThreadRef"]) {
      const own = withoutNodes(
        editor.state,
        name,
        (node) => host === `account:${node.attrs["computer"] as string}`,
      );
      if (own) editor.view.dispatch(own);
    }
  }, [host, editor]);

  const voiceSelection = useRef({ from: 1, to: 1 });
  const focusAfterVoice = useRef(false);
  // Where this box dictates. `menus` goes while a host is disconnected, which isn't moving.
  const voiceScope = useRef("");
  if (menus) voiceScope.current = `${hostId}:${runId ?? repo ?? ""}`;
  const voice = useVoice({
    focused: voiceFocused,
    enabled: !!onSend && !disabledReason && !uploading,
    hotkey: !newThread,
    scope: voiceScope.current,
    starting() {
      voiceSelection.current = { from: editor.state.selection.from, to: editor.state.selection.to };
      setTrigger(undefined);
    },
    inserted(transcript) {
      if (editor.isDestroyed) return;
      const { from, to } = voiceSelection.current;
      const doc = editor.state.doc;
      const before = doc.textBetween(Math.max(0, from - 1), from, "\n");
      const after = doc.textBetween(to, Math.min(doc.content.size, to + 1), "\n");
      // A cleaned-up transcript can hold paragraphs and lists: lines as Shift+Enter types them, or
      // in a code block, its plain text.
      const { schema, tr } = editor.state;
      const inserted = voiceText(transcript, before, after);
      const lines = inserted.split("\n");
      const nodes = lines.flatMap((line, i) => [
        ...(i > 0 ? [schema.nodes["hardBreak"]!.create()] : []),
        ...(line ? [schema.text(line)] : []),
      ]);
      editor.view.dispatch(
        doc.resolve(from).parent.type.spec.code
          ? tr.insertText(inserted, from, to)
          : tr.replaceWith(from, to, nodes),
      );
      focusAfterVoice.current = true;
    },
    clean: (text) => cleanDictation(text, hostId, { backend: target, repo, runId }),
  });
  voiceBusy.current = voice.phase !== "idle";
  const canSend =
    !!onSend && !disabledReason && !sendWaits && !empty && !uploading && !voiceBusy.current;
  useEffect(() => {
    editor.setEditable(voice.phase === "idle" && !uploading);
    if (voice.phase === "idle" && focusAfterVoice.current) {
      focusAfterVoice.current = false;
      // Not from a field or tile the user moved to while it was cleaned up.
      const active = document.activeElement;
      if (voiceFocused && (!active || active === document.body || box.current?.contains(active)))
        editor.commands.focus();
    }
  }, [editor, voice.phase, uploading, voiceFocused]);

  // Tokens typed or recalled before their list arrived become chips once it does.
  useEffect(() => {
    const mentions = tokensIn(editor.state, known);
    if (mentions) editor.view.dispatch(mentions);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `known` reads only these lists.
  }, [editor, loadedCommands, loadedPaths]);

  useEffect(() => {
    if (!insert) return;
    // A space apart from what's typed.
    const project = editor.isEmpty || /\s$/.test(editor.getText()) ? "" : " ";
    editor
      .chain()
      .focus("end")
      .insertContent(project + insert)
      .run();
  }, [insert, editor]);

  useEffect(() => {
    // After this render, since the box draws its chips at once.
    if (restore) queueMicrotask(() => putBack(restore));
    // Once for each message, with this render's box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restore]);

  const suggested = useRef<string>(undefined);
  useEffect(() => {
    if (!suggest) return;
    const line = { type: "paragraph", content: [{ type: "text", text: suggest.text }] };
    if (editor.isEmpty || editor.getText() === suggested.current)
      editor.commands.setContent({ type: "doc", content: [line] });
    else
      editor.commands.insertContentAt(editor.state.doc.content.size, [{ type: "paragraph" }, line]);
    editor.commands.focus("end");
    suggested.current = suggest.text;
  }, [suggest, editor]);

  useEffect(() => {
    if (!cite) return;
    // The card takes a line of its own, and a line break after it puts the caret on the next line,
    // at the text's height, not the card's.
    editor
      .chain()
      .focus("end")
      .insertContent([{ type: "citeRef", attrs: cite }, { type: "hardBreak" }])
      .run();
  }, [cite, editor]);

  // Every access level, and those `target` lacks can't be picked, so the menu keeps its size as the
  // model changes. Plan only where it's a choice at all.
  const access: AccessChoice | undefined =
    permissions.length > 0
      ? {
          value: permission,
          levels: (Object.keys(accessOptions) as AgentPermission[])
            .filter((p) => p !== "plan" || showsPlan)
            .map((p) => {
              const { label, description, icon } = accessOptions[p];
              return {
                value: p,
                label: t(label),
                description: description && t(description),
                icon,
                disabled: permissions.includes(p)
                  ? undefined
                  : t("{{provider}} doesn't have this access level", {
                      provider: providerName(targetBackend!),
                    }),
                note: p === "manual" && manualDenied ? t(manualDenials[manualDenied]) : undefined,
              };
            }),
          onChange: (picked) => {
            setPermission(picked);
            dismiss(accessKey);
            if (run && started && target === backend && picked !== permission)
              onPermission?.(picked);
          },
        }
      : undefined;
  // The run's model, with its access, and effort, each its own menu, at the end of the line under
  // the box.
  const pickers = run && (
    <div ref={controls} className="composer-pickers">
      {/* Every provider, and an open run can't pick those it can't move to. It opens when nothing
          can change too, to say why and what the access is. */}
      {(model || access) && (
        <ModelMenu
          catalog={catalog}
          unavailable={blocked}
          value={model}
          onChange={pickModel}
          access={access}
          locked={optionsDisabled}
        />
      )}
      {efforts && (
        // A disabled fieldset turns off every control in it, and its title says why.
        <fieldset disabled={!!optionsDisabled} title={optionsDisabled} className="contents">
          <EffortMenu
            value={effort}
            onChange={setEffort}
            contexts={contexts}
            context={context}
            onContext={setContext}
            fastMode={hasFast ? instanceOf(model!.provider)?.kind : undefined}
            fast={fast}
            onFast={setFast}
          />
        </fieldset>
      )}
    </div>
  );

  // Files and sidebar threads dropped anywhere on the box or the line under it are added, before the
  // editor can take them as text. Not while the voice pill holds the box.
  const dropTarget = {
    onDragOver: (e) => {
      const { types } = e.dataTransfer;
      if (voiceBusy.current) return;
      const thread = !!attach && types.includes(threadDragType);
      if (types.includes("Files") || thread) e.preventDefault();
      if (thread) e.dataTransfer.dropEffect = "copy";
      setDropOver(types.includes("Files") || thread);
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(false);
    },
    onDropCapture: (e) => {
      setDropOver(false);
      if (voiceBusy.current) return;
      const thread = attach ? draggedThread(e.dataTransfer) : undefined;
      if (e.dataTransfer.files.length === 0 && !thread) return;
      e.preventDefault();
      e.stopPropagation();
      if (!thread) return void addFiles([...e.dataTransfer.files]);
      // Run ids are the host's own, so another computer's thread can't come along.
      if (thread.hostId !== attach?.hostId)
        setAttachError("A thread on another computer can't be attached here.");
      else {
        // Where it's dropped in the text, else at its end.
        const at = editor.view.dom.contains(e.target as Node)
          ? editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos
          : undefined;
        if (at === undefined) editor.commands.focus("end");
        addThreads([thread.runId], at === undefined ? undefined : { from: at, to: at });
      }
    },
  } satisfies HTMLAttributes<HTMLDivElement>;

  return (
    <div className="composer w-full">
      <div className="relative">
        <VoicePill {...voice} anchor={box} />
        {/* Not hidden with the box under the voice pill: a request can be answered meanwhile. */}
        {top}
        {/* Not a form: Enter in one of its menus' searches sends nothing. */}
        <div
          {...dropTarget}
          // Held in place under the pill, so the transcript doesn't jump as it takes the box's place.
          inert={voice.phase !== "idle"}
          data-voice={voice.phase !== "idle" || undefined}
          data-stacked={stacked || undefined}
          ref={box}
          className={`composer-shell @container/composer relative z-10 rounded-prompt border bg-surface shadow-composer focus-within:border-foreground/20 ${dropOver ? "border-ring" : "border-border"}`}
        >
          {menuOpen && (
            // A popover, so it shows over a request that's open (Pill.tsx).
            <div
              ref={showMenu}
              popover="manual"
              data-below={menuBelow || undefined}
              className="composer-menu animate-fade-in overflow-hidden rounded-lg border border-border bg-surface p-0 text-foreground shadow-composer"
            >
              <div className="group/scroll relative">
                <div
                  ref={menuList}
                  id={menuId}
                  role="listbox"
                  aria-label={
                    trigger.kind === "/"
                      ? t("Commands")
                      : trigger.kind === "#"
                        ? t("Pull requests")
                        : entries[0] && entries[0].group !== "Files"
                          ? t("Threads and files")
                          : t("Files")
                  }
                  className="max-h-72 overflow-y-auto p-1.5"
                >
                  {entries.map((entry, i) => (
                    <ReactFragment key={entry.key}>
                      {entry.group !== entries[i - 1]?.group && (
                        <div
                          role="presentation"
                          className="px-2.5 pt-2 pb-1 text-meta font-medium text-faint-foreground"
                        >
                          {t(entry.group)}
                        </div>
                      )}
                      <div
                        id={`${menuId}-${i}`}
                        role="option"
                        aria-selected={i === highlighted}
                        aria-disabled={entry.disabled}
                        // The box keeps focus, so typing goes on filtering.
                        onMouseDown={(e) => {
                          e.preventDefault();
                          if (!entry.disabled) entry.pick();
                        }}
                        // Not while Enter sends: the highlight is what Enter picks.
                        onMouseMove={() => !waits && setActive(i)}
                        className={`flex h-9 w-full cursor-default items-center gap-2.5 rounded-md px-2.5 text-left text-body ${i === highlighted ? "bg-hover" : ""} ${entry.disabled ? "opacity-50" : ""}`}
                      >
                        <span className="grid size-4 shrink-0 place-items-center text-muted-foreground [&_img]:size-4 [&_svg]:size-4">
                          {entry.icon}
                        </span>
                        <span
                          data-label
                          className={`max-w-[55%] shrink-0 truncate font-medium ${entry.labelColor ?? ""}`}
                        >
                          {entry.label}
                        </span>
                        {entry.hint && (
                          <span className="shrink-0 font-mono text-caption text-faint-foreground">
                            {entry.hint}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate text-meta text-faint-foreground">
                          {entry.description}
                        </span>
                        {entry.badge && (
                          <span className="flex max-w-[30%] shrink-0 items-center gap-1.5 truncate rounded-md bg-hover px-1.5 py-0.5 text-caption text-muted-foreground [&_svg]:size-3.5">
                            {entry.badge}
                          </span>
                        )}
                        {entry.where && (
                          <span className="flex max-w-[30%] shrink-0 items-center gap-1.5 truncate text-meta text-faint-foreground [&_svg]:size-3.5">
                            {entry.where}
                          </span>
                        )}
                        {entry.meta && (
                          <span className="w-7 shrink-0 text-right text-meta text-faint-foreground tabular-nums">
                            {entry.meta}
                          </span>
                        )}
                      </div>
                    </ReactFragment>
                  ))}
                  {loading && (
                    <p
                      role="status"
                      className="flex items-center gap-2 px-2.5 py-2 text-meta text-faint-foreground"
                    >
                      <LoaderCircle className="size-3.5 animate-spin" />
                      {loading}
                    </p>
                  )}
                </div>
                <ScrollThumb target={menuDom} />
              </div>
              {entries.length > 0 && (
                <div className="flex items-start gap-3 border-t border-border px-3.5 py-2 text-meta text-faint-foreground">
                  <p className="line-clamp-2 min-w-0 flex-1 text-muted-foreground">
                    {entries[highlighted]?.detail}
                  </p>
                  <span aria-hidden className="flex shrink-0 items-center gap-2.5">
                    {[
                      ["↑↓", t("move")],
                      ...(waits ? [] : [["↵", t("pick")]]),
                      ["esc", t("close")],
                    ].map(([key, what]) => (
                      <span key={key} className="flex items-center gap-1">
                        <kbd className="rounded-sm border border-border px-1 font-sans text-caption leading-4">
                          {key}
                        </kbd>
                        {what}
                      </span>
                    ))}
                  </span>
                </div>
              )}
            </div>
          )}
          {attached && (
            <fieldset
              // Locked while files upload: what's there now is what's sent.
              disabled={uploading}
              className="composer-attachments m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 px-4.5 pt-4"
            >
              {images.map((image, i) => (
                <span key={i} className="relative">
                  <button
                    type="button"
                    aria-label={t("Open image {{number}}", { number: i + 1 })}
                    onClick={() => setShown(image)}
                    className="block cursor-zoom-in rounded-xl"
                  >
                    <img
                      src={imageUrl(image)}
                      alt={t("Image {{number}}", { number: i + 1 })}
                      className="size-14 rounded-xl border border-border object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={t("Remove image {{number}}", { number: i + 1 })}
                    onClick={() => removeImage(i)}
                    className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-border bg-surface text-muted-foreground shadow-sm hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {files.map((f, i) => (
                <FileCard
                  key={`${f.name}-${f.lastModified}-${i}`}
                  file={f}
                  progress={sending?.file === f ? sending.share : undefined}
                  failed={sending?.file === f && sending.failed}
                  onRemove={() => setFiles((all) => all.filter((_, j) => j !== i))}
                />
              ))}
              {files.length > 0 && !sendsFiles && (
                <span className="text-meta text-faint-foreground">
                  {t("Not sent to the agent yet")}
                </span>
              )}
            </fieldset>
          )}
          {shown && images.includes(shown) && (
            <Lightbox
              images={images.map((image, i) => ({
                src: imageUrl(image),
                name: t("Image {{number}}", { number: i + 1 }),
              }))}
              index={images.indexOf(shown)}
              onIndex={(i) => setShown(images[i])}
              onClose={() => setShown(undefined)}
            />
          )}
          <div className="composer-row">
            <button
              type="button"
              aria-label={t("Attach files")}
              title={t("Attach files")}
              onClick={() => filePicker.current?.click()}
              className="composer-action composer-attach"
            >
              <Plus />
            </button>
            <div ref={textArea} className="composer-text group/scroll relative min-w-0 flex-1">
              {!text && (
                <p
                  aria-hidden
                  className="composer-placeholder animate-fade-in pointer-events-none absolute truncate text-reading leading-relaxed text-faint-foreground"
                >
                  {placeholder}
                </p>
              )}
              <RefsContext.Provider
                // No removing while files upload, as in the tray: what's there now is what's sent.
                value={{
                  images,
                  removeImage: uploading ? undefined : removeImage,
                  threads: attach?.state,
                  others: attach?.others,
                  catalog,
                  models: sentAs,
                }}
              >
                <EditorContent editor={editor} />
              </RefsContext.Provider>
              <ScrollThumb target={editorDom} />
            </div>
            <input
              ref={filePicker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            {/* Voice, and send or stop, as one group of round buttons after the text, or under it. */}
            <div className="composer-actions">
              {usage?.summary && !narrow && (
                <UsageRing
                  data={usage}
                  onCompact={compactable ? () => void compactNow() : undefined}
                />
              )}
              <button
                type="button"
                aria-label={t("Voice input")}
                title={voice.hotkey ? t("Voice input (hold Fn)") : t("Voice input")}
                disabled={!onSend || !!disabledReason || uploading}
                onClick={voice.start}
                className="composer-action composer-mic"
              >
                <Mic />
              </button>
              {/* T3 Code's toggle: on, the next message compacts the stale context first. */}
              {stale !== undefined && !showStop && (
                <button
                  type="button"
                  aria-pressed={!keepHistory}
                  aria-label={t("Compact {{tokens}} tokens of history before sending", {
                    tokens: tokensShort(stale),
                  })}
                  title={
                    keepHistory
                      ? t("Next send keeps all {{tokens}} tokens. Click to compact first.", {
                          tokens: tokensShort(stale),
                        })
                      : t(
                          "Next send compacts {{tokens}} tokens first. Click to keep the full history.",
                          { tokens: tokensShort(stale) },
                        )
                  }
                  onClick={() => setKeepHistory((keep) => !keep)}
                  className="composer-compact"
                >
                  <Minimize2 aria-hidden />
                  <span className="composer-detail">{keepHistory ? t("Keep") : t("Compact")}</span>
                  <span className="text-muted-foreground">{tokensShort(stale)}</span>
                </button>
              )}
              {showStop ? (
                <button
                  type="button"
                  aria-label={stopping ? t("Stopping") : t("Stop")}
                  disabled={stopping}
                  onClick={() => void stop()}
                  className="composer-pop composer-action composer-stop"
                >
                  {stopping ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <span className="size-2.5 rounded-[2.5px] bg-current" />
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={t("Send")}
                  aria-busy={!!sendWaits}
                  title={sendWaits}
                  disabled={!canSend}
                  onClick={() => void submit()}
                  className="composer-send composer-action send-sky bg-send text-send-foreground"
                >
                  {sendWaits ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <ArrowUp className="size-4" />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {(tab || pickers) && (
        <div
          {...dropTarget}
          // Stays below the box and fades with it while the voice pill stands in for them.
          inert={voice.phase !== "idle"}
          data-voice={voice.phase !== "idle" || undefined}
          className="composer-settings @container/composer"
        >
          <div className="composer-place">{tab}</div>
          {pickers}
        </div>
      )}
      {footer}
    </div>
  );
}
