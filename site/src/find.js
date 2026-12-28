// The docs' search as it is used: a field, and the list of what it finds. The keyboard on the docs' home
// and the box that "/" opens on every page each have one. Nothing typed here leaves the page.
import { files } from "./files.js";
import { Search } from "./search.js";

/** An element with its attributes and what goes in it. */
export function el(name, own = {}, ...inside) {
  const element = document.createElement(name);
  for (const [key, value] of Object.entries(own)) if (value !== undefined) element.setAttribute(key, value);
  element.append(...inside);
  return element;
}

let asked, ready;
/** The index, read the first time a search starts, and again after a failure. */
const index = () =>
  (asked ??= fetch(files["search.json"])
    .then((reply) => (reply.ok ? reply.json() : Promise.reject(new Error(String(reply.status)))))
    .then((json) => (ready = new Search(json)))
    .catch((error) => {
      asked = undefined;
      throw error;
    }));

let count = 0;

export class Finder {
  /** `changed` is called with what is typed and, once the index is here, the keys worth pressing next. */
  constructor({ label, most, changed = () => {} }) {
    const id = `finder-${++count}`;
    Object.assign(this, { id, most, changed, at: -1, options: [] });
    this.input = el("input", {
      type: "text", role: "combobox", "aria-label": label, "aria-expanded": "false", "aria-controls": id, "aria-autocomplete": "list",
      placeholder: label, autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "go",
    });
    this.list = el("div", { id, class: "hits", role: "listbox", "aria-label": "Results" });
    this.status = el("p", { class: "status", role: "status" });
    this.input.addEventListener("input", () => this.search());
    this.input.addEventListener("keydown", (event) => this.key(event));
    this.input.addEventListener("focus", () => void index().then(() => this.tell(), () => {}));
  }

  get query() {
    return this.input.value;
  }
  set query(text) {
    this.input.value = text;
    this.search();
  }

  /** Takes a key pressed on the drawn keyboard. */
  take(key) {
    if (key === "Enter") this.open();
    else this.query = key === "Backspace" ? this.query.slice(0, -1) : this.query + key;
  }

  async search() {
    const query = this.query;
    if (!query.trim()) return this.show([], "");
    if (!ready) this.status.textContent = "Loading the docs";
    let found;
    try {
      found = await index();
    } catch {
      if (this.query === query) this.show([], "The search didn't load. Check your connection, then type again.");
      return;
    }
    if (this.query !== query) return;
    const { hits, total } = found.find(query, this.most);
    const places = `${total} ${total === 1 ? "place" : "places"} in the docs`;
    if (!hits.length) this.show(hits, `Nothing in the docs has “${query.trim()}”`);
    else if (!total) this.show(hits, "No place in the docs has all of that. These come closest.");
    else this.show(hits, hits.some(({ every }) => !every) ? `${places}, then the closest others` : places);
  }

  show(hits, said) {
    this.options = hits.map((hit, i) => {
      const option = el("a", { role: "option", id: `${this.id}-${i}`, href: hit.url, tabindex: "-1", "aria-selected": "false" },
        el("b", {}, hit.heading || hit.title),
        el("small", {}, [hit.section, hit.heading && hit.title !== hit.section ? hit.title : ""].filter(Boolean).join(" / ")),
        el("span", {}, ...hit.cut.map(([text, match]) => (match ? el("mark", {}, text) : text))),
      );
      option.addEventListener("pointermove", () => this.at !== i && this.pick(i, false));
      return option;
    });
    this.list.replaceChildren(...this.options);
    this.list.hidden = !hits.length;
    this.list.scrollTop = 0;
    this.input.setAttribute("aria-expanded", String(hits.length > 0));
    this.status.textContent = said;
    this.pick(hits.length ? 0 : -1);
    this.tell();
  }

  /** Says what was typed and what could follow it, once the index can. */
  tell() {
    if (!this.query.trim()) return this.changed(this.query, undefined);
    void index().then((found) => this.changed(this.query, found.next(this.query)), () => this.changed(this.query, undefined));
  }

  pick(at, scroll = true) {
    this.options[this.at]?.setAttribute("aria-selected", "false");
    this.at = at;
    const option = this.options[at];
    option?.setAttribute("aria-selected", "true");
    if (option) this.input.setAttribute("aria-activedescendant", option.id);
    else this.input.removeAttribute("aria-activedescendant");
    if (scroll) option?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  open() {
    this.options[this.at]?.click();
  }

  key(event) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const all = this.options.length;
    const to = { ArrowDown: this.at + 1, ArrowUp: this.at - 1 }[event.key];
    if (to !== undefined && all) this.pick((to + all) % all);
    else if (event.key === "Enter") this.open();
    else return;
    event.preventDefault();
  }
}
