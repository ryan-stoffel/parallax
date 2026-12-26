// The color of an orchestrator's icon, for the user's messages in its chat (0114): the one picked
// for its glyph, or for an uploaded image (0038), which has none of its own, the image's main one.
import { useEffect, useState } from "react";

import type { ChosenIcon } from "../protocol/generated/protocol";
import { imageUrl } from "./images";

// Of an image with no color to speak of, such as a black and white logo.
const neutral = "oklch(0.6 0 0)";
const found = new Map<string, string>();
const hues = 24;

/** The hue most of an image's color is in, as an oklch color, or `neutral` when it's all grays. */
export function mainColor(pixels: Uint8ClampedArray): string {
  const bins = Array.from({ length: hues }, () => ({ a: 0, b: 0, chroma: 0 }));
  let seen = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]! < 128) continue;
    seen++;
    const [r, g, b] = [0, 1, 2].map((n) => {
      const c = pixels[i + n]! / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const chroma = Math.hypot(A, B);
    if (chroma < 0.04) continue;
    const turn = (Math.atan2(B, A) / (2 * Math.PI) + 1) % 1;
    const bin = bins[Math.floor(turn * hues) % hues]!;
    bin.a += A * chroma;
    bin.b += B * chroma;
    bin.chroma += chroma;
  }
  // With its neighbors, so a color that falls between two still counts as one.
  const near = (i: number) => [-1, 0, 1].map((n) => bins[(i + n + hues) % hues]!);
  const sum = (i: number) => near(i).reduce((n, bin) => n + bin.chroma, 0);
  const best = bins.reduce((most, _, i) => (sum(i) > sum(most) ? i : most), 0);
  const chroma = sum(best);
  // A speck of color on a gray image isn't its color.
  if (!seen || chroma / seen < 0.006) return neutral;
  const [a, b] = near(best).reduce(([a, b], bin) => [a + bin.a, b + bin.b], [0, 0]);
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return `oklch(0.6 ${(Math.hypot(a, b) / chroma).toFixed(3)} ${hue.toFixed(1)})`;
}

/** `icon`'s color as CSS. An image's is read once, and is `neutral` until then. */
export function useIconTone(icon?: ChosenIcon): string {
  const image = icon?.image;
  const url = image && imageUrl(image);
  const [, read] = useState(0);
  useEffect(() => {
    if (!url || found.has(url)) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      const size = 32;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const to = canvas.getContext("2d", { willReadFrequently: true });
      if (!to) return;
      to.drawImage(img, 0, 0, size, size);
      found.set(url, mainColor(to.getImageData(0, 0, size, size).data));
      if (live) read((n) => n + 1);
    };
    img.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  if (url) return found.get(url) ?? neutral;
  return icon?.color ? `var(--project-${icon.color})` : "var(--accent)";
}
