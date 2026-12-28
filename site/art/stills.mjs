// Takes the pictures the home page and the docs' home show where they can't draw their models:
// assets/art/*.webp, each scene on a clear background, once as a wide screen frames it and once as a
// phone does.
//
//   pnpm dev                                      # in another terminal
//   CHROME=/path/to/chrome node art/stills.mjs [http://localhost:8787 [scene ...]]
//
// Run `pnpm build` after it. It also prints where the hero's keys are, which home.css repeats as `.k-*`.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run, send, wait } from "./chrome.mjs";

const out = fileURLToPath(new URL("../assets/art/", import.meta.url));
const [, , url = "http://localhost:8787", ...only] = process.argv;

/** In the page: one scene's part of the canvas, as a WebP. */
async function take(at, widest) {
  const [stage] = performance.getEntriesByType("resource").filter(({ name }) => /\/stage\.\w+\.js$/.test(name));
  const { draw, views } = await import(stage.name);
  document.documentElement.style.scrollBehavior = "auto";
  const box = document.querySelector(at).getBoundingClientRect();
  scrollTo(0, scrollY + box.top + box.height / 2 - innerHeight / 2);
  await new Promise((done) => setTimeout(done, 2500));
  // Alone: the cable reaches into its neighbors.
  const others = views.filter((view) => view.at !== at && view.ready);
  for (const view of others) view.ready = false;
  draw(performance.now(), true);
  for (const view of others) view.ready = true;
  const { area } = views.find((view) => view.at === at);
  const canvas = document.querySelector(".stage");
  const gl = canvas.getContext("webgl2");
  const unit = canvas.width / document.documentElement.clientWidth;
  const top = canvas.getBoundingClientRect().top + scrollY;
  const [w, h] = [Math.round(area.width * unit), Math.round(area.height * unit * (at === "#board" ? 2 / 3 : 1))]; // the page ends where its keys stand
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(Math.round(area.x * unit), canvas.height - Math.round((area.y - top) * unit) - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const image = new ImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const from = ((h - 1 - y) * w + x) * 4;
      const to = (y * w + x) * 4;
      // Light that was added to the page covers it as little as its brightness lets it.
      const cover = Math.max(pixels[from], pixels[from + 1], pixels[from + 2], pixels[from + 3]);
      for (let c = 0; c < 3; c++) image.data[to + c] = cover ? (pixels[from + c] * 255) / cover : 0;
      image.data[to + 3] = cover;
    }
  const whole = new OffscreenCanvas(w, h);
  whole.getContext("2d").putImageData(image, 0, 0);
  const share = Math.min(1, widest / w);
  const small = new OffscreenCanvas(Math.round(w * share), Math.round(h * share));
  const ctx = small.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(whole, 0, 0, small.width, small.height);
  const bytes = new Uint8Array(await (await small.convertToBlob({ type: "image/webp", quality: 0.86 })).arrayBuffer());
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return { width: small.width, height: small.height, data: btoa(text) };
}

const keys = () =>
  [...document.querySelectorAll("#keys .key")].map((key) => {
    const [box, all] = [key.getBoundingClientRect(), key.parentElement.getBoundingClientRect()];
    const share = (n, of) => `${((n / of) * 100).toFixed(1)}%`;
    return `.${key.classList[1]} { left: ${share(box.x - all.x, all.width)}; top: ${share(box.y - all.y, all.height)}; width: ${share(box.width, all.width)}; height: ${share(box.height, all.height)}; }`;
  });

/** The scenes on each page, by the picture's name. */
const PAGES = {
  "/": { hero: "#keys", desk: "#devices", review: "#turn", phones: "#tilt", machines: "#floor", globe: "#globe", wire: "#wire", chip: "#chip", sky: "#sky", board: "#board" },
  "/docs": { deck: "#deck" },
};
mkdirSync(out, { recursive: true });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
for (const [suffix, width, height, widest] of [["", 1440, 1500, 1600], ["-slim", 390, 1300, 900]]) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  for (const [path, all] of Object.entries(PAGES)) {
    const scenes = Object.entries(all).filter(([name]) => !only.length || only.includes(name));
    if (!scenes.length) continue;
    await send("Page.navigate", { url: new URL(path, url).href });
    await wait(4000);
    if ("hero" in Object.fromEntries(scenes)) console.log((await run(keys)).join("\n"));
    for (const [name, at] of scenes) {
      const { data, ...size } = await run(take, at, name === "globe" ? widest * 0.65 : widest); // its dots are heavy
      const bytes = Buffer.from(data, "base64");
      writeFileSync(join(out, `${name}${suffix}.webp`), bytes);
      console.log(`${name}${suffix} ${size.width}x${size.height} ${bytes.length}`);
    }
  }
}
process.exit();
