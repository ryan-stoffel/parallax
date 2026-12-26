// The prototype's own controls (0114): the three themes, and starting over.
import "./theme.css";

type Look = "gray" | "black" | "light";
const root = document.documentElement;
const look = () => (localStorage.getItem("proto:look") ?? "gray") as Look;
const bar = document.createElement("div");
bar.className = "proto-bar";
const buttons = new Map<Look, HTMLButtonElement>();
const button = (label: string, run: () => void) => {
  const b = document.createElement("button");
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", run);
  bar.append(b);
  return b;
};
const swatch = (name: Look, label: string, run: () => void) => {
  const b = button(label, run);
  b.dataset["look"] = name;
  return b;
};
const themes: [Look, string][] = [
  ["gray", "Dark gray"],
  ["black", "True black"],
  ["light", "Light"],
];
for (const [name, label] of themes)
  buttons.set(
    name,
    swatch(name, label, () => {
      localStorage.setItem("proto:look", name);
      localStorage.setItem("parallax.theme", name === "light" ? "light" : "dark");
      draw();
    }),
  );
const tint = button("Your messages: soft or strong color", () => {
  localStorage.setItem("proto:bubble", root.dataset["bubble"] === "strong" ? "soft" : "strong");
  draw();
});
tint.dataset["tint"] = "";
button("Start over", () => location.reload()).textContent = "↺";
function draw() {
  root.classList.toggle("dark", look() !== "light");
  root.classList.toggle("proto-black", look() === "black");
  root.dataset["bubble"] = localStorage.getItem("proto:bubble") ?? "soft";
  for (const [name, b] of buttons) b.setAttribute("aria-pressed", String(name === look()));
}
localStorage.setItem("parallax.theme", look() === "light" ? "light" : "dark");
draw();
document.body.append(bar);
