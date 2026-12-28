// Finds out whether the browser can draw the models, and starts on the first of them: its code and its
// files at once, since each would otherwise be found only when the one before it has come.
import { code, files } from "./files.js";
import { NEEDS } from "./needs.js";

const root = document.documentElement;

/** Once the page has been drawn. A page in the background isn't, so that gives up after a moment. */
const painted = () =>
  new Promise((done) => {
    requestAnimationFrame(() => setTimeout(done));
    setTimeout(done, 1000);
  });

/** The page keeps its own pictures, and may have them all. */
const plain = () => (root.classList.remove("live"), root.classList.add("plain", "free"));

/**
 * `first` lists the scenes to ask for right away. Gives a promise for the graphics chip's name, if the
 * browser tells it, and one for stage.js once it draws, or for nothing where it can't.
 */
export function begin(first) {
  if (!("WebGL2RenderingContext" in window && "DecompressionStream" in window)) return plain(), { chip: "", stage: Promise.resolve() };
  // The other pictures wait for the first scene, unless the reader is on the way to them.
  addEventListener("scroll", () => root.classList.add("free"), { once: true, passive: true });
  const scripts = [code.stage, ...code.others, ...first.flatMap((at) => code.scenes[at])].map((path) => import(path));
  for (const script of scripts) script.catch(() => {}); // whoever needs it finds out

  const canvas = document.createElement("canvas");
  // The canvas that stage.js goes on with: two would take a phone twice as long. Even one is a tenth of a
  // second there, so the page's text comes first.
  const context = painted().then(() => canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true }));
  const draw = async () => {
    const graphics = await context;
    if (!graphics) return void plain();
    // Only now, for a browser that can't draw them has no use for them.
    const early = new Map([...new Set(first.flatMap((at) => NEEDS[at]))].map((name) => [name, fetch(files[`${name}.bin`])]));
    for (const reply of early.values()) reply.catch(() => {}); // whoever reads it finds out
    const stage = await scripts[0];
    await new Promise((done) => setTimeout(done)); // running three.js was one long step, and this is another
    stage.start({ canvas, context: graphics, early });
    return stage;
  };
  const stage = draw();
  stage.catch((error) => (console.warn(error), plain()));
  return { chip: context.then((graphics) => String(graphics?.getParameter(graphics.RENDERER) ?? "")), stage };
}
