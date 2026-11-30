// CSS the renderer makes at run time goes in constructed stylesheets the document adopts, not in
// <style> elements, which the hosted client's CSP refuses (0108). No CSP governs these.

/** A constructed stylesheet holding `css`. */
export function sheetOf(css: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
}

/** Adopts `sheet` after the document's other stylesheets. Returns what drops it. */
export function adopt(sheet: CSSStyleSheet): () => void {
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  return () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  };
}
