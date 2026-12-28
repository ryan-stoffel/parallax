// The download buttons: which system this is, the button's words for it, and the card that says what
// happened. The links work without any of it: the Worker then goes by the browser's User-Agent.
import { $ } from "./page.js";

const NAMES = {
  mac: ["Mac", "Parallax for a Mac with Apple silicon.", "apple"],
  windows: ["Windows", "Parallax for Windows.", "windows"],
  "windows-arm64": ["Windows", "Parallax for Windows on Arm.", "windows"],
  linux: ["Linux", "Parallax for Linux, as an AppImage. Make it executable before you open it.", "tux"],
  "linux-arm64": ["Linux", "Parallax for Linux on Arm, as an AppImage. Make it executable before you open it.", "tux"],
};

/** What a browser runs on: one of the systems above, "phone", or nothing if it can't tell. */
export function systemOf({ userAgent, maxTouchPoints = 0 }) {
  if (/Android|iPhone|iPad|iPod|Mobile/.test(userAgent)) return "phone";
  // An iPad says it's a Mac, and no Mac has a touch screen.
  if (/Macintosh/.test(userAgent)) return maxTouchPoints > 1 ? "phone" : "mac";
  if (/Windows NT/.test(userAgent)) return "windows";
  if (/CrOS/.test(userAgent)) return undefined;
  if (/Linux (aarch64|arm64)/.test(userAgent)) return "linux-arm64";
  if (/Linux x86_64/.test(userAgent)) return "linux";
  return undefined;
}

/** The same once the processor is known, from the browser (Chrome and Edge) or its graphics (Firefox). */
export function exactly(system, processor = "", graphics = "") {
  if (system === "mac") return processor === "x86" || /Intel|Radeon|AMD|GeForce/.test(graphics) ? "intel" : system;
  if (processor === "arm" && (system === "windows" || system === "linux")) return `${system}-arm64`;
  return system;
}

export let system;

/** Sets the buttons up. `graphics` is a promise for what the browser calls its graphics, and `terminal` opens the other way to install. */
export async function downloads(graphics, terminal) {
  const card = $("#got");
  const [title, body, again, more, share, mark] = ["h3", "p", ".again", ".more", ".share", "use"].map((part) => card.querySelector(part));
  const main = [...document.querySelectorAll("[data-get]")];
  const say = (link, words) => link.dataset.get === "" && (link.querySelector(".say").textContent = words);
  let from;

  const settle = () => {
    for (const link of main) {
      if (system === "phone") say(link, "Get it on your computer");
      else if (system) say(link, `Download for ${NAMES[system === "intel" ? "mac" : system][0]}`);
      if (NAMES[system]) link.href = `/download/${system}`;
    }
    // Its own logo gives this computer's version too.
    if (system?.endsWith("-arm64")) for (const link of document.querySelectorAll(`.platforms a[href="/download/${system.slice(0, -6)}"]`)) link.href = `/download/${system}`;
  };

  const shut = () => {
    if (card.hidden) return;
    const inside = card.contains(document.activeElement);
    card.hidden = true;
    if (inside) from?.focus({ preventScroll: true });
  };

  const show = (what, heading, words, icon) => {
    title.textContent = heading;
    body.textContent = words;
    mark.setAttribute("href", `#${icon}`);
    card.dataset.what = what;
    // Off and on again, so a second download is announced and moves like the first.
    card.hidden = true;
    void card.offsetWidth;
    card.hidden = false;
  };

  addEventListener("click", (event) => {
    const link = event.target.closest?.('a[href^="/download"]');
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const wants = link.pathname.split("/")[2] ?? "";
    if (!card.contains(link)) from = link;
    if (system === "phone") {
      event.preventDefault();
      show("phone", "Get it on your computer", `Parallax runs on macOS, Windows, and Linux. Open ${location.host} there.`, "laptop");
      share.querySelector(".say").textContent = navigator.share ? "Send yourself the link" : "Copy the link";
    } else if (system === "intel" && (wants === "mac" || !wants) && !card.contains(link)) {
      event.preventDefault();
      show("intel", "Parallax needs Apple silicon", "This looks like a Mac with an Intel chip, and there's no version for those.", "apple");
      again.textContent = "It has Apple silicon. Download it.";
      again.href = "/download/mac";
    } else if (NAMES[wants]) {
      // The link itself starts the download, and the page stays. The page isn't told whether there was a
      // file, so the card doesn't say that one is coming down. Without one, the browser goes to the
      // releases page.
      show("file", "Getting the latest nightly", NAMES[wants][1], NAMES[wants][2]);
      again.textContent = "Didn't start? Try again.";
      again.href = `/download/${wants}`;
      more.hidden = !wants.startsWith("linux");
    } else return;
    // A keyboard's reader goes to the card, whose link is far from the button on the page.
    if (!event.detail || !NAMES[system]) card.focus({ preventScroll: true });
  });

  more.addEventListener("click", (event) => {
    event.preventDefault();
    shut();
    terminal(from);
  });
  share.addEventListener("click", async () => {
    const link = `${location.origin}/`;
    try {
      if (navigator.share) return void (await navigator.share({ title: "Parallax", url: link }));
      await navigator.clipboard.writeText(link);
      share.querySelector(".say").textContent = "Copied";
    } catch {
      // Closed without choosing, or not allowed. The address is in the card.
    }
  });
  card.querySelector(".shut").addEventListener("click", shut);
  addEventListener("pagehide", shut); // nor is the card still there after coming back from that page
  addEventListener("keydown", (event) => event.key === "Escape" && !$("dialog[open]") && shut());

  system = systemOf(navigator);
  settle();
  const about = navigator.userAgentData?.getHighEntropyValues?.(["architecture"]).catch(() => undefined);
  system = exactly(system, "", await graphics);
  system = exactly(system, (await about)?.architecture, await graphics);
  settle();
}
