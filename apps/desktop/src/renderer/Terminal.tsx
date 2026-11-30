import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useRef } from "react";

import type { TerminalTarget } from "../preload/bridge";
import { adopt } from "./styleSheets";
import { terminalAppShortcut } from "./ui";

const mac = () => window.parallax.platform === "darwin";

/**
 * xterm.js writes its rows' size, font, and colors, and its scrollbar's colors, into <style>
 * elements in `screen`, which the hosted client's CSP refuses (0108). This applies their text,
 * which xterm makes from the theme, the font, and the measured cells, as an adopted stylesheet,
 * kept in step as xterm rewrites it. Returns what stops it.
 */
function adoptXtermStyles(screen: Element): () => void {
  const sheet = new CSSStyleSheet();
  const drop = adopt(sheet);
  const styles = () => [...screen.children].filter((child) => child instanceof HTMLStyleElement);
  const copy = () =>
    sheet.replaceSync(
      styles()
        .map((style) => style.textContent)
        .join("\n"),
    );
  // The <style> elements' text, not the rows beside them, which change on every write.
  const edits = new MutationObserver(copy);
  const watch = () => {
    for (const style of styles())
      edits.observe(style, { childList: true, characterData: true, subtree: true });
    copy();
  };
  const added = new MutationObserver(watch);
  added.observe(screen, { childList: true });
  watch();
  return () => {
    added.disconnect();
    edits.disconnect();
    drop();
  };
}

/**
 * An xterm.js terminal showing main's terminal `id`, which it opens on `target` when it mounts and
 * ends when it unmounts, unless it `keep`s it running in plxd for the next view. What's typed and
 * printed only passes between the two. `onStart` is called once what it runs has started, and
 * `onEnd` gets an error for people if it couldn't start, or nothing once what it ran exits. Its
 * colors follow the app theme, with `background` the CSS token behind it, or none over a
 * see-through window. Import it lazily:
 * xterm.js is large.
 */
export function TerminalView({
  id,
  target,
  label,
  background = "--surface",
  keep = false,
  onStart,
  onEnd,
}: {
  id: string;
  target: TerminalTarget;
  /** The terminal's accessible name. */
  label: string;
  background?: string;
  /** Leaves it running when the view unmounts, as a thread's shell does. */
  keep?: boolean;
  onStart?: () => void;
  /** Called with an error for people if it couldn't start, else with how it exited. */
  onEnd?: (error?: string, exitCode?: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const began = useEffectEvent(() => onStart?.());
  const ended = useEffectEvent((error?: string, exitCode?: number) => onEnd?.(error, exitCode));
  // The target when it mounted. Another target is another terminal: key it by its target.
  const opened = useRef(target);

  useEffect(() => {
    const element = container.current!;
    const theme = () => {
      const style = getComputedStyle(element);
      const color = (token: string) => style.getPropertyValue(token).trim();
      return {
        // Over a see-through window (.translucent, appearance.ts), the glass behind shows through.
        background: document.documentElement.classList.contains("translucent")
          ? "#00000000"
          : color(background),
        foreground: color("--foreground"),
        cursor: color("--foreground"),
      };
    };
    // The monospace font and size from Settings > Appearance (appearance.ts), on <html>.
    const font = () => {
      const style = getComputedStyle(document.documentElement);
      const family = style.getPropertyValue("--code-font").trim();
      return {
        fontFamily: `${family && `${family}, `}"JetBrains Mono Nerd Font", ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`,
        fontSize: Number(style.getPropertyValue("--code-size")) || 12,
      };
    };
    const term = new Terminal({
      ...font(),
      cursorBlink: true,
      allowTransparency: true,
      theme: theme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // Links go to main, which opens https ones in the browser.
    term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri)));
    // The app's shortcuts reach only the app, but plain Ctrl+letter ones outside macOS, which stay
    // the shell's (`terminalAppShortcut`). Outside macOS, Ctrl+V pastes and Ctrl+C copies a
    // selection, as Cmd does on a Mac.
    term.attachCustomKeyEventHandler(
      (e) =>
        !terminalAppShortcut(e) &&
        (mac() ||
          e.type !== "keydown" ||
          !e.ctrlKey ||
          !(e.key === "v" || (e.key === "c" && term.hasSelection()))),
    );
    term.open(element);
    const unstyle = adoptXtermStyles(element.querySelector(".xterm-screen")!);
    // Hidden, it has no size to fit; it fits once shown.
    const fitShown = () => element.clientWidth > 0 && fit.fit();
    fitShown();

    const stop = window.parallax.onTerminal(id, (message) => {
      if (message.type === "exit") return ended(undefined, message.exitCode);
      if (message.type === "replay") term.reset();
      term.write(message.data);
    });
    // What's typed before the shell starts waits for it: main drops input to a terminal it
    // hasn't opened yet, and the shell opens only once the fonts load.
    let typed: string[] | undefined = [];
    term.onData((data) => (typed ? typed.push(data) : window.parallax.terminalInput(id, data)));
    term.onResize(({ cols, rows }) => window.parallax.resizeTerminal(id, cols, rows));
    const observer = new ResizeObserver(fitShown);
    observer.observe(element);
    // The `dark` class on <html> switches the theme's tokens (theme.ts), and its style holds the
    // monospace font and size.
    const themes = new MutationObserver(() => {
      term.options.theme = theme();
      Object.assign(term.options, font());
      fitShown();
    });
    themes.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    let live = true;
    // The shell starts once the Nerd Font icons have loaded: xterm.js measures a glyph's width
    // once, so an icon drawn before its font arrives would stay a cell off.
    void document.fonts
      .load('12px "JetBrains Mono Nerd Font"', "\ue0a0")
      .catch(() => {})
      .then(() =>
        live ? window.parallax.openTerminal(id, opened.current, term.cols, term.rows) : undefined,
      )
      .then((error) => {
        if (!live) return;
        if (error) return ended(error);
        for (const data of typed ?? []) window.parallax.terminalInput(id, data);
        typed = undefined;
        began();
      });
    term.focus();

    return () => {
      live = false;
      observer.disconnect();
      themes.disconnect();
      stop();
      if (!keep) window.parallax.closeTerminal(id);
      term.dispose();
      unstyle();
    };
  }, [id, background, keep]);

  return <div ref={container} role="group" aria-label={label} className="h-full overflow-hidden" />;
}
