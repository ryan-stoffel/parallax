// Runs the home page: its download buttons and terminal, and its models where the browser can draw
// them. Without that, or without WebGL, the page shows a picture of each instead, and reads the same.
import { downloads, system } from "./get.js";
import { $ } from "./page.js";
import { begin } from "./start.js";
import { terminal } from "./terminal.js";

const [top, below] = [$("#keys").getBoundingClientRect(), $("#devices").getBoundingClientRect()];
// The first screen has the keys, and on a phone the cable that hangs from them.
const first = scrollY || location.hash ? [] : top.bottom < innerHeight * 0.95 ? ["#keys", "#cable"] : ["#keys"];
const begun = begin(first);
// A very tall window has more than the first picture in it.
if (below.top < innerHeight) document.documentElement.classList.add("free");
let stage;
begun.stage.then((loaded) => (stage = loaded), () => {});
downloads(begun.chip, terminal(() => stage, () => Boolean(system?.startsWith("windows"))));
