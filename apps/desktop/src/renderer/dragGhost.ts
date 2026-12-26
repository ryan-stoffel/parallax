// The card a dragged thread row travels as (0114, prototype): a copy of the row that follows the
// pointer, shrinks over an orchestrator that would take it, and slides into that one's stack when it
// drops. The browser's own drag image can't change or move once the drag starts, so it's left blank.

let ghost:
  | { el: HTMLElement; row: HTMLElement; over: boolean; aside: boolean; ox: number; below: number }
  | undefined;
/** What a drop here would do, beside the pointer. */
let note: HTMLElement | undefined;
let blank: HTMLImageElement | undefined;
const at = { x: 0, y: 0, tx: 0, ty: 0, tilt: 0, aside: 0 };
let frame = 0;

const still = () => document.documentElement.classList.contains("reduce-motion");

function step() {
  if (!ghost) return;
  const dx = at.tx - at.x;
  at.x += dx * 0.42;
  at.y += (at.ty - at.y) * 0.42;
  at.tilt += (Math.max(-5, Math.min(5, dx * 0.12)) - at.tilt) * 0.2;
  const scale = ghost.over ? 0.62 : 0.94;
  // Over a card it stands aside, down and to the right, so that one's title still shows.
  at.aside += ((ghost.aside ? 1 : 0) - at.aside) * 0.3;
  const [x, y] = [at.x + at.aside * 44, at.y + at.aside * 30];
  ghost.el.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${still() ? 0 : (1.2 + at.tilt).toFixed(2)}deg) scale(var(--ghost-scale, ${scale}))`;
  ghost.el.style.setProperty("--ghost-scale", String(scale));
  // Right under it.
  if (note)
    note.style.transform = `translate3d(${x - ghost.ox * scale}px, ${y + ghost.below * scale + 8}px, 0)`;
  frame = requestAnimationFrame(step);
}

/** Says `text` beside the pointer, faintly when a drop here would do nothing, or nothing without. */
function say(text?: string, no = false) {
  if (!text) {
    note?.remove();
    note = undefined;
    return;
  }
  if (!note) {
    note = document.createElement("div");
    note.className = "drag-note";
    note.setAttribute("aria-hidden", "true");
    note.append(document.createElement("span"));
    document.body.append(note);
  }
  note.toggleAttribute("data-no", no);
  note.firstElementChild!.textContent = text;
}

/** Starts one for the row `target` is in, with `count` threads in the drag. */
export function startGhost(target: EventTarget | null, e: DragEvent, count: number) {
  endGhost();
  const row = (target as HTMLElement | null)?.closest<HTMLElement>("li[data-kind]");
  if (!row || !e.dataTransfer) return;
  if (!blank) {
    blank = new Image();
    blank.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  }
  // happy-dom has none.
  e.dataTransfer.setDragImage?.(blank, 0, 0);
  const box = row.getBoundingClientRect();
  const el = document.createElement("div");
  el.className = "drag-ghost";
  el.setAttribute("aria-hidden", "true");
  const face = row.querySelector<HTMLElement>("[data-row]")!.cloneNode(true) as HTMLElement;
  for (const gone of face.querySelectorAll("[popover]")) gone.remove();
  for (const a of ["id", "data-row", "data-kind", "aria-current"]) face.removeAttribute(a);
  face.tabIndex = -1;
  el.append(face);
  if (count > 1) {
    el.dataset["many"] = "";
    const badge = document.createElement("span");
    badge.className = "drag-ghost-count";
    badge.textContent = String(count);
    el.append(badge);
  }
  el.style.width = `${box.width}px`;
  // Held where the pointer took it, so it shrinks toward the pointer too.
  const [ox, oy] = [e.clientX - box.left, e.clientY - box.top];
  el.style.transformOrigin = `${ox}px ${oy}px`;
  el.style.left = `${-ox}px`;
  el.style.top = `${-oy}px`;
  document.body.append(el);
  Object.assign(at, {
    x: e.clientX,
    y: e.clientY,
    tx: e.clientX,
    ty: e.clientY,
    tilt: 0,
    aside: 0,
  });
  ghost = { el, row, over: false, aside: false, ox, below: box.height - oy };
  frame = requestAnimationFrame(step);
}

/** Follows the pointer to `x`, `y`. */
export function moveGhost(x: number, y: number) {
  // A drag that leaves the window reports 0, 0.
  if (x || y) Object.assign(at, { tx: x, ty: y });
}

/** Whether it's over something that would take it in, and what `text` says of a drop there. */
export function ghostOver(over: boolean, text?: string) {
  if (!ghost) return;
  ghost.aside = over;
  say(text, !over);
  if (ghost.over === over) return;
  ghost.over = over;
  ghost.el.toggleAttribute("data-over", over);
}

/** Slides it under `card`, the orchestrator's that took it, and away. */
export function dropGhostInto(card: HTMLElement) {
  const g = ghost;
  say();
  if (!g) return;
  ghost = undefined;
  cancelAnimationFrame(frame);
  const to = card.getBoundingClientRect();
  const from = g.el.getBoundingClientRect();
  if (still()) return g.el.remove();
  const fall = [to.left + to.width / 2 - (from.left + from.width / 2), to.bottom - 10 - from.top];
  const base = g.el.style.transform;
  g.el
    .animate(
      [
        { transform: base, opacity: 1 },
        {
          transform: `translate(${fall[0]! * 0.7}px, ${fall[1]! * 0.35}px) ${base}`,
          opacity: 1,
          offset: 0.45,
        },
        { transform: `translate(${fall[0]}px, ${fall[1]}px) ${base} scaleY(0.25)`, opacity: 0 },
      ],
      { duration: 340, easing: "cubic-bezier(.3,.7,.2,1)" },
    )
    .addEventListener("finish", () => g.el.remove());
}

/** Takes it away: back to its row when nothing took it. */
export function endGhost() {
  const g = ghost;
  say();
  if (!g) return;
  ghost = undefined;
  cancelAnimationFrame(frame);
  const home = g.row.isConnected ? g.row.getBoundingClientRect() : undefined;
  if (!home || still()) return g.el.remove();
  const from = g.el.getBoundingClientRect();
  const base = g.el.style.transform;
  g.el
    .animate(
      [
        { transform: base, opacity: 1 },
        {
          transform: `translate(${home.left - from.left}px, ${home.top - from.top}px) ${base}`,
          opacity: 0,
        },
      ],
      { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" },
    )
    .addEventListener("finish", () => g.el.remove());
}
