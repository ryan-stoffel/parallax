// The four keys at the foot of the page, in order. No page and no drawing here, so a test can run it.
export const CODE = ["p", "l", "x", "enter"];
const PAUSE = 3000; // how long, in milliseconds, before the lit keys go out

/** Whether a key press is meant for the keys on the page. `focused` is the element that has the focus. */
export function heard(event, focused) {
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  if (focused?.closest?.("dialog, input, textarea, select, [contenteditable]")) return false;
  // Enter opens a link or presses a button that has the focus, and does nothing else.
  return !(event.key === "Enter" && focused?.closest?.("a, button, summary"));
}

/** Follows the keys as they come. `lit` is how many of the code are in. */
export class Code {
  lit = 0;
  since = 0;
  /** Takes a key at `now`, and says whether it finished the code. */
  take(key, now) {
    this.tick(now);
    // Shift, arrows, and Tab are not a try at it.
    if (key.length > 1 && key.toLowerCase() !== "enter") return false;
    key = key.toLowerCase();
    this.lit = key === CODE[this.lit] ? this.lit + 1 : key === CODE[0] ? 1 : 0;
    this.since = now;
    if (this.lit < CODE.length) return false;
    this.lit = 0;
    return true;
  }
  tick(now) {
    if (this.lit && now - this.since > PAUSE) this.lit = 0;
  }
}
