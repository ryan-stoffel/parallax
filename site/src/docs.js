// Runs the docs: the search on every page, the contents that follow the reader, the copy buttons, and on
// the docs' home the keyboard. A page reads the same without it.
import { heard } from "./code.js";
import { el, Finder } from "./find.js";
import { $, still } from "./page.js";

const look = $("#look");
const coarse = matchMedia("(pointer: coarse)");

// ---- The search box that opens over a page ------------------------------------------------------

const box = new Finder({ label: "Search the docs", most: 24 });
const shut = el("button", { type: "button", class: "key-button" }, "Close");
const dialog = el("dialog", { class: "search", "aria-label": "Search the docs" },
  el("div", { class: "field" }, box.input, shut),
  box.list,
  el("p", { class: "foot" }, box.status, el("span", { class: "keys-help", "aria-hidden": "true" }, el("kbd", {}, "↑"), el("kbd", {}, "↓"), " to move ", el("kbd", {}, "↵"), " to open ", el("kbd", {}, "esc"), " to close")),
);
document.body.append(dialog);
shut.addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  // A press outside it, or on a result, which may be on this page.
  if (event.target === dialog || (event.target.closest("a") && !event.metaKey && !event.ctrlKey && !event.shiftKey)) dialog.close();
});

function ask(query = "") {
  if (dialog.open) return;
  const pages = $("#pages");
  if (pages?.matches(":popover-open")) pages.hidePopover();
  dialog.showModal();
  box.query = query;
  box.input.focus();
}

for (const button of document.querySelectorAll("[data-search]")) {
  button.hidden = false;
  button.addEventListener("click", () => ask());
}

// ---- The docs' home -----------------------------------------------------------------------------

/** The field on the home, while it is on the screen. */
let field;
if (look) {
  let deck; // what src/deck.js can be told, once it draws
  const found = $("#found");
  const finder = new Finder({
    label: "Search the docs",
    most: 8,
    changed(query, keys) {
      look.classList.toggle("asking", Boolean(query.trim()));
      found.hidden = !query.trim();
      deck?.light(query ? (keys ?? new Set()) : undefined, Boolean(query));
    },
  });
  found.append(finder.list, finder.status);
  const { input } = finder;
  $("#field").append(input, el("kbd", { "aria-hidden": "true" }, "/"));
  $("#field").hidden = false;
  field = { finder, seen: () => $("#field").getBoundingClientRect().bottom > 0 };

  // A phone's own keyboard would cover all of this, so a tap on the field opens the box instead.
  // On the click and not before it, which would go to the open box and shut it.
  input.addEventListener("click", (event) => (event.pointerType === "touch" || coarse.matches) && ask(finder.query));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && finder.query) finder.query = "";
    if (!event.metaKey && !event.ctrlKey && !event.altKey) deck?.press(event.key);
  });

  const probe = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  if (probe && "DecompressionStream" in window) {
    probe.getExtension("WEBGL_lose_context")?.loseContext();
    import("./stage.js").then(async (stage) => {
      stage.deck.take = (key) => {
        finder.take(key);
        if (!coarse.matches) input.focus({ preventScroll: true });
      };
      await stage.start();
      deck = stage.deck;
    }).catch((error) => console.warn(error));
  }
}

addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (field?.seen() && !dialog.open) field.finder.input.select();
    else ask();
    return;
  }
  if (!heard(event, document.activeElement)) return;
  const here = field?.seen();
  if (event.key === "/") {
    event.preventDefault();
    if (here) field.finder.input.focus({ preventScroll: true });
    else ask();
  } else if (here && /^[\p{L}\p{N}]$/u.test(event.key)) field.finder.input.focus({ preventScroll: true }); // which then takes the letter
});

// ---- A page -------------------------------------------------------------------------------------

/** Marks the heading being read in the contents beside the page, and moves their light to it. */
function follow(contents) {
  const links = [...contents.querySelectorAll("a")];
  const heads = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let now, waiting;
  const mark = () => {
    waiting = false;
    const line = innerHeight * 0.28;
    let at = Math.max(0, heads.findLastIndex((head) => head.getBoundingClientRect().top < line));
    if (scrollY + innerHeight > document.documentElement.scrollHeight - 4) at = Math.max(at, heads.findLastIndex((head) => head.getBoundingClientRect().top < innerHeight));
    if (at === now) return;
    links[now]?.removeAttribute("aria-current");
    links[(now = at)].setAttribute("aria-current", "true");
    contents.style.setProperty("--at", `${links[at].offsetTop}px`);
    contents.style.setProperty("--tall", `${links[at].offsetHeight}px`);
    if (contents.scrollHeight > contents.clientHeight) contents.scrollTo({ top: links[at].offsetTop - contents.clientHeight / 2, behavior: still ? "instant" : "smooth" });
  };
  const soon = () => {
    if (!waiting) requestAnimationFrame(mark);
    waiting = true;
  };
  addEventListener("scroll", soon, { passive: true });
  addEventListener("resize", soon);
  mark();
}
const contents = $(".contents");
if (contents) follow(contents);

const here = $(".here");
here?.addEventListener("click", (event) => event.target.closest("a") && (here.open = false));

const pages = $("#pages");
if (pages) {
  const current = pages.querySelector("[aria-current]");
  const show = () => current && (pages.scrollTop = current.getBoundingClientRect().top - pages.getBoundingClientRect().top + pages.scrollTop - pages.clientHeight / 2);
  show();
  pages.addEventListener("toggle", (event) => event.newState === "open" && show());
  // The list stands beside the page once there is room, and is no popover then.
  matchMedia("(min-width: 901px)").addEventListener("change", () => pages.matches(":popover-open") && pages.hidePopover());
}

for (const code of document.querySelectorAll(".code")) {
  const pre = code.querySelector("pre");
  // A block that scrolls must be reachable from the keyboard to be read to its end.
  const wide = () => {
    const over = pre.scrollWidth > pre.clientWidth;
    if (over) pre.tabIndex = 0;
    else pre.removeAttribute("tabindex");
  };
  new ResizeObserver(wide).observe(pre);
  const say = el("span", { "aria-live": "polite" }, "Copy");
  const button = el("button", { type: "button", class: "key-button copy" }, say);
  code.append(button);
  let later;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      say.textContent = "Copied";
      button.classList.add("done");
    } catch {
      // Not allowed to, so the text is selected for the reader to copy.
      getSelection().selectAllChildren(pre);
      say.textContent = "Selected";
    }
    clearTimeout(later);
    later = setTimeout(() => {
      say.textContent = "Copy";
      button.classList.remove("done");
    }, 2500);
  });
}
