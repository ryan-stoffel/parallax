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

/**
 * Text to read as it is, of any length: only what's in view is drawn. A character that shows
 * nothing or turns the text around, Unicode's tags included, shows as a red dot. Its own module,
 * so CodeMirror loads on first use.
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
        highlightSpecialChars({ addSpecialChars: /[\u{e0000}-\u{e007f}]/gu }),
        EditorView.contentAttributes.of({ "aria-label": label }),
      ],
    });
    return () => view.destroy();
  }, [text, label]);
  return <div ref={box} className="h-full" />;
}
