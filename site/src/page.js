// What the page's own script uses, with or without the models.
export const $ = (selector) => document.querySelector(selector);
export const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
