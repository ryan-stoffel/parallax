// Every page's script: the GitHub button's star and fork counts. The page asks its own site for them,
// at /counts, and the site asks GitHub (worker/counts.js). Without them the button is a plain link.
import { $, still } from "./page.js";

const EVERY = 60_000;

/** A count in the few characters the button has room for. It rounds down, so it never says too many. */
export function short(count) {
  if (count < 1000) return String(count);
  const [unit, letter] = count < 1e6 ? [1e3, "k"] : [1e6, "M"];
  const tenths = Math.floor(count / (unit / 10));
  return `${tenths < 100 && tenths % 10 ? tenths / 10 : Math.floor(tenths / 10)}${letter}`;
}

/** The same for a screen reader, in full. */
export const said = ({ stars, forks }) =>
  `${stars.toLocaleString("en-US")} ${stars === 1 ? "star" : "stars"}, ${forks.toLocaleString("en-US")} ${forks === 1 ? "fork" : "forks"}`;

/** Turns `flaps` from what they show to `text`. Only the ones that change roll over. */
function turn(flaps, text) {
  const before = [...flaps.children].map((flap) => flap.lastElementChild?.dataset.is ?? flap.textContent);
  const shift = before.length - text.length; // they line up at the right
  if (!shift && before.join("") === text) return;
  flaps.replaceChildren(
    ...[...text].map((to, i) => {
      if (to === ".") return Object.assign(document.createElement("i"), { textContent: to });
      const flap = Object.assign(document.createElement("span"), { className: "flap" });
      const was = /^\w$/.test(before[i + shift] ?? "") ? before[i + shift] : " ";
      for (const [is, name] of was === to || still ? [[to, ""]] : [[was, "was"], [to, ""]]) {
        const leaf = document.createElement("b");
        leaf.dataset.is = is;
        if (name) leaf.className = name;
        flap.append(leaf);
      }
      return flap;
    }),
  );
}

function show(button, counts) {
  const tally = button.querySelector(".tally");
  const first = tally.hidden;
  tally.hidden = false;
  for (const part of tally.children) turn(part.querySelector(".flaps"), short(counts[part.dataset.count]));
  button.querySelector("[data-counts]").textContent = ` ${said(counts)}`;
  // The button opens to make room for its counter.
  if (first && !still) {
    const { width, paddingLeft } = getComputedStyle(tally);
    tally.animate([{ width: 0, paddingInline: 0, opacity: 0 }, { width, paddingInline: paddingLeft, opacity: 1 }], { duration: 420, easing: "cubic-bezier(0.2, 1.1, 0.4, 1)" });
  }
}

/** How long to wait after each ask before the next, in milliseconds: a minute, then twice as long each time. */
export const waits = (asks) => Math.min(2 ** (asks - 1), 10) * 60_000;
/** Someone who comes back to a tab gets new counts when its last are this old. */
const OLD = 120_000;

function follow(button) {
  let asks = 0;
  let asked, timer;
  const ask = async () => {
    clearTimeout(timer);
    // The first may be the browser's own copy, from the page before. The others are for something newer.
    const cache = asks++ ? "no-cache" : "default";
    asked = Date.now();
    timer = setTimeout(look, waits(asks));
    try {
      const reply = await fetch("/counts", { cache });
      if (reply.status === 200) show(button, await reply.json());
    } catch {
      // The numbers that are there stay, and it asks again later.
    }
  };
  // Nobody sees a hidden page, so it doesn't ask. When it's shown again it asks if that's due.
  const look = () => {
    if (document.hidden) return;
    const age = Date.now() - asked;
    if (!asks || age >= OLD || age >= waits(asks)) return ask();
    clearTimeout(timer);
    timer = setTimeout(look, waits(asks) - age);
  };
  look();
  document.addEventListener("visibilitychange", look);
}

if (globalThis.document) {
  const button = $(".github");
  if (button) follow(button);
  const menu = $("#menu");
  const shut = () => menu.matches(":popover-open") && menu.hidePopover();
  if (menu?.hidePopover) {
    // The menu is for a narrow screen. One that is turned or widened while it's open shows its links itself.
    matchMedia("(max-width: 640px)").addEventListener("change", shut);
    // Tab leads out of it to the page behind. Its own button is still part of it.
    document.addEventListener("focusin", ({ target }) => menu.contains(target) || target.matches(".menu") || shut());
  }
}
