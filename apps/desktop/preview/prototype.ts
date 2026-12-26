// The preview's own controls (0114): the three themes, the messages' color, and starting over.
import { currentAppearance, setAppearance } from "../src/renderer/appearance";
import "./theme.css";

type Look = "gray" | "black" | "light";
const looks: [Look, string][] = [
  ["gray", "Dark gray"],
  ["black", "True black"],
  ["light", "Light"],
];
const theme = () => localStorage.getItem("parallax.theme");
const look = (): Look =>
  theme() === "light"
    ? "light"
    : currentAppearance().darkTheme === "parallax-black"
      ? "black"
      : "gray";
const bar = document.createElement("div");
bar.className = "proto-bar";
const button = (label: string, run: () => void) => {
  const b = document.createElement("button");
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", run);
  bar.append(b);
  return b;
};
const buttons = looks.map(([name, label]) => {
  const b = button(label, () => {
    if (name !== "light")
      setAppearance({ darkTheme: name === "black" ? "parallax-black" : "parallax-dark" });
    localStorage.setItem("parallax.theme", name === "light" ? "light" : "dark");
    draw();
  });
  b.dataset["look"] = name;
  return [name, b] as const;
});
button("Your messages: soft or strong color", () =>
  setAppearance({ bubbles: currentAppearance().bubbles === "strong" ? "soft" : "strong" }),
).dataset["tint"] = "";
button("Start over", () => location.reload()).textContent = "↺";
function draw() {
  document.documentElement.classList.toggle("dark", look() !== "light");
  for (const [name, b] of buttons) b.setAttribute("aria-pressed", String(name === look()));
}
if (!theme()) localStorage.setItem("parallax.theme", "dark");
draw();
document.body.append(bar);
