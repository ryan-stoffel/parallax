// "Install from a terminal": a laptop rises over the page and opens, with the command on its screen.
// The words are the page's own text in a dialog. The laptop is drawn behind them by stage.js, and a
// browser without that shows the same dialog with a plain frame.
import { $, still } from "./page.js";

const TYPING = 1100; // milliseconds for a command
const room = matchMedia("(min-height: 560px) and (min-width: 360px)"); // for a laptop: home.css has the same numbers

/** Sets the dialog up. `stage` gives stage.js once it runs, and `windows` says whether to start on Windows' tab. */
export function terminal(stage, windows) {
  const dialog = $("#terminal");
  const [screen, copy] = [$("#term"), $("#copy")];
  const tabs = [...dialog.querySelectorAll("[role=tab]")];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
  const notes = [...dialog.querySelectorAll(".note")];
  const commands = panels.map((panel) => panel.querySelector("code").textContent);
  let at = 0, typing = 0, laptop, going, copied, opener;

  /** Writes a command out. All of it is there from the start for a screen reader or a selection. */
  const type = () => {
    cancelAnimationFrame(typing);
    const code = panels[at].querySelector("code");
    const [typed, rest] = [document.createElement("span"), document.createElement("span")];
    typed.className = "typed";
    rest.className = "rest";
    code.replaceChildren(typed, rest);
    const began = performance.now();
    const step = (now) => {
      const t = still ? 1 : Math.min(1, Math.max(0, now - began) / TYPING);
      const n = Math.round(commands[at].length * t);
      typed.textContent = commands[at].slice(0, n);
      rest.textContent = commands[at].slice(n);
      if (t < 1) typing = requestAnimationFrame(step);
    };
    step(began);
  };

  const pick = (index, focus) => {
    at = index;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === at));
      tab.tabIndex = i === at ? 0 : -1;
      panels[i].hidden = notes[i].hidden = i !== at;
    });
    if (focus) tabs[at].focus();
    fresh();
    if (screen.classList.contains("on")) type();
  };
  const fresh = () => {
    clearTimeout(copied);
    copy.classList.remove("done");
    copy.querySelector(".say").textContent = "Copy the command";
  };

  const lit = () => {
    if (!dialog.open || going || screen.classList.contains("on")) return;
    screen.classList.add("on");
    type();
  };

  /** Takes the laptop away, and leaves the plain frame with the command in it. */
  const plain = () => {
    dialog.classList.remove("drawn");
    laptop?.end();
    laptop = undefined;
    lit();
  };
  room.addEventListener("change", () => !room.matches && dialog.classList.contains("drawn") && plain());

  const open = async (from) => {
    if (dialog.open) return;
    going = false;
    opener = from;
    pick(windows() ? 1 : 0);
    dialog.classList.remove("going");
    document.documentElement.classList.add("held");
    dialog.showModal();
    // Without a keyboard's ring until one is used.
    tabs[at].focus({ focusVisible: !from?.matches(":active") });
    const ready = room.matches ? stage() : undefined;
    dialog.classList.toggle("drawn", Boolean(ready));
    const lent = await ready?.lend($("#bench"), lit, plain).catch(() => undefined);
    // It may have been closed or made too small for a laptop since.
    if (!dialog.classList.contains("drawn")) lent?.end();
    else laptop ??= lent; // one that was asked for before the dialog was closed and opened again may be there
    if (!laptop) plain();
  };

  const ended = () => {
    cancelAnimationFrame(typing);
    screen.classList.remove("on");
    dialog.classList.remove("drawn", "going");
    document.documentElement.classList.remove("held");
    laptop?.end();
    laptop = undefined;
    // Safari doesn't focus a link that is clicked, so it has none to go back to.
    opener?.focus({ preventScroll: true, focusVisible: false });
  };

  /** Closes the lid, then the dialog. */
  const close = async () => {
    if (going) return;
    going = true;
    dialog.classList.add("going");
    if (!still) await Promise.race([laptop?.close(), new Promise((done) => setTimeout(done, laptop ? 520 : 180))]);
    dialog.close();
  };

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("close", ended);
  dialog.addEventListener("click", ({ target }) => {
    if (!target.closest(".term") || target.closest(".shut")) close();
  });
  tabs.forEach((tab, i) => tab.addEventListener("click", () => pick(i)));
  dialog.querySelector("[role=tablist]").addEventListener("keydown", (event) => {
    const to = { ArrowLeft: 0, ArrowRight: 1, Home: 0, End: 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    pick(to, true);
  });
  copy.addEventListener("click", async () => {
    const say = copy.querySelector(".say");
    try {
      await navigator.clipboard.writeText(commands[at]);
      say.textContent = "Copied";
      copy.classList.add("done");
      laptop?.nod();
    } catch {
      // Not allowed to, so the command is selected for the reader to copy.
      getSelection().selectAllChildren(panels[at].querySelector("code"));
      say.textContent = "Selected. Now copy it";
    }
    clearTimeout(copied);
    copied = setTimeout(fresh, 4000);
  });

  for (const link of document.querySelectorAll("[data-terminal]")) {
    // The laptop's files, a moment before they're needed. A finger enters it too.
    for (const type of ["pointerenter", "focus"]) link.addEventListener(type, () => room.matches && stage()?.expect());
    link.addEventListener("click", (event) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(link);
    });
  }
  return open;
}
