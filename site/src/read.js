// The contents list beside a long page: a light goes along it to the section being read. Without script
// it's the same list of links.
import { $ } from "./page.js";

/** How far from the top of the screen a heading counts as reached. A link to one leaves it at 32. */
const LINE = 120;

/** Which of `tops`, the headings' distances from the top of the screen, is being read. At the page's end it's
 *  the one just asked for, `named`, if that one can't go higher, and the last one otherwise. */
export function reading(tops, atEnd, named = -1) {
  if (atEnd) return tops[named] > 0 ? named : tops.length - 1;
  return Math.max(0, tops.findLastIndex((top) => top <= LINE));
}

function follow(list) {
  const links = [...list.querySelectorAll("a")];
  const heads = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let now, waiting;
  const look = () => {
    waiting = false;
    const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
    const next = reading(heads.map((head) => head.getBoundingClientRect().top), atEnd, links.findIndex((link) => link.hash === location.hash));
    if (next === now) return;
    links[now]?.removeAttribute("aria-current");
    const link = links[(now = next)];
    link.setAttribute("aria-current", "location");
    list.style.setProperty("--at", `${link.offsetTop}px`);
    list.style.setProperty("--long", `${link.offsetHeight}px`);
    // A short window can't show the whole list, so it goes along too, by itself: not with the page.
    const [top, foot] = [link.offsetTop, link.offsetTop + link.offsetHeight];
    if (top < list.scrollTop || foot > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 2;
  };
  const soon = () => waiting || ((waiting = true), requestAnimationFrame(look));
  addEventListener("scroll", soon, { passive: true });
  addEventListener("hashchange", soon); // two sections at the page's end, with nowhere to scroll
  addEventListener("resize", () => ((now = undefined), soon()));
  look();
  // On a phone the list covers the text it leads to.
  list.addEventListener("click", (event) => event.target.closest("a") && (list.closest("details").open = false));
}

const list = globalThis.document && $(".contents ul");
if (list) follow(list);
