import { EditorState } from "@codemirror/state";
import { EditorView, highlightSpecialChars } from "@codemirror/view";
import { useEffect, useRef } from "react";

const look = EditorView.theme({
  "&": { height: "100%", color: "var(--foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": { padding: "12px 0" },
  ".cm-line": { padding: "0 16px" },
  ".cm-specialChar": { color: "var(--danger)" },
});

/** Where each tag of the flags of England, Scotland, and Wales goes, which spell those flags. */
const flagTags = ["gbeng", "gbsct", "gbwls"].flatMap((name) => {
  const tags = Array.from(name, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0)));
  tags.push("\u{e007f}");
  return tags.map((_, i) => `(?<=\u{1f3f4}${tags.slice(0, i).join("")})${tags.slice(i).join("")}`);
});

/**
 * Every character that shows nothing, beside those CodeMirror marks itself. Those flags' tags, an
 * emoji's selector and joiner, and the joiners between letters of Arabic's and India's scripts,
 * change how the text looks, so one of them in its place isn't matched.
 */
export const hidden = new RegExp(
  String.raw`(?!${flagTags.join("|")}|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\d#*])\ufe0f|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d|(?<=[\u0600-\u109f\u1780-\u18af\ufb50-\ufdff\ufe70-\ufefc])[\u200c\u200d])\p{Default_Ignorable_Code_Point}`,
  "gu",
);

/**
 * Text to read as it is, of any length: only what's in view is drawn. A character that shows
 * nothing or turns the text around shows as a red dot. Its own module, so CodeMirror loads on first
 * use.
 */
export default function PlainText({ text, label }: { text: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = new EditorView({
      parent: box.current!,
      doc: text,
      extensions: [
        look,
        EditorState.readOnly.of(true),
        EditorView.lineWrapping,
        highlightSpecialChars({ addSpecialChars: hidden }),
        EditorView.contentAttributes.of({ "aria-label": label }),
      ],
    });
    return () => view.destroy();
  }, [text, label]);
  return <div ref={box} className="h-full" />;
}
