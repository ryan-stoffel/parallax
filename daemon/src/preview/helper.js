// Loaded into an agent's browser tab before each action (PLX-639): finds the one element a
// locator names, and snapshots the page with refs for `aria-ref=` locators, without the values of
// secret fields.
window.__plx ||= (() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const tags = {
    button: "button", summary: "button", select: "combobox", textarea: "textbox", img: "img",
    nav: "navigation", main: "main", ul: "list", ol: "list", li: "listitem", table: "table",
    form: "form", dialog: "dialog", header: "banner", footer: "contentinfo",
  };
  const inputs = {
    checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button",
    image: "button", range: "slider", search: "searchbox", hidden: null,
  };
  const role = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      return type in inputs ? inputs[type] : "textbox";
    }
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (el.isContentEditable) return "textbox";
    return tags[tag] ?? null;
  };
  // Whether a field holds something the agent mustn't read (PLX-1962): it is or was a password
  // field (fields.js), the page draws it as dots, or its autocomplete says it's a password, a
  // one-time code, or payment details. A code split into one-character boxes often names only its first one.
  const secret = (el) => {
    const { seen, names } = el.ownerDocument.defaultView?.__plxFields ?? {};
    // Only a field stands in for another: a heading may well have a password field's name as its id.
    const known = (name) => !!names?.has(name) && el.matches("input,select,textarea");
    const hints = (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
    return (
      el.type === "password" || !!seen?.has(el) || known(el.name) || known(el.id) ||
      ("value" in el && getComputedStyle(el).webkitTextSecurity !== "none") ||
      hints.some((hint) => /^(current-password|new-password|one-time-code|cc-.+)$/.test(hint)) ||
      (el.maxLength === 1 && !!(el.form ?? el.getRootNode()).querySelector('[autocomplete~="one-time-code" i]'))
    );
  };
  // An element's text. textContent, unlike innerText, has what a text area started with.
  const text = (el) => {
    if (!el || secret(el)) return "";
    return el.innerText || ([...el.querySelectorAll("textarea")].some(secret) ? "" : el.textContent);
  };
  const name = (el) => {
    const by = el.getAttribute("aria-labelledby");
    const label =
      el.getAttribute("aria-label") ||
      (by && by.split(/\s+/).map((id) => text(document.getElementById(id))).join(" ")) ||
      text(el.labels?.[0]) ||
      el.getAttribute("alt") ||
      el.getAttribute("title") ||
      (["button", "submit", "reset"].includes(el.type) ? el.value : "") ||
      el.getAttribute("placeholder") ||
      text(el) ||
      "";
    return label.replace(/\s+/g, " ").trim().slice(0, 100);
  };
  const unquote = (text) => text.replace(/^(["'])([\s\S]*)\1$/, "$2");
  const all = () => [...document.querySelectorAll("*")].filter(visible);
  const find = (locator, selector) => {
    const what = locator ?? selector;
    let found;
    if (selector != null) found = [...document.querySelectorAll(selector)];
    else if (locator.startsWith("aria-ref=")) {
      found = [...document.querySelectorAll(`[data-plx-ref="${CSS.escape(locator.slice(9))}"]`)];
      if (found.length === 0)
        throw new Error(`No element has ${locator}: refs expire on navigation or a new snapshot. Take a new preview_snapshot.`);
    } else if (locator.startsWith("role=")) {
      const m = /^role=([\w-]+)(?:\[name=([\s\S]+)\])?$/.exec(locator);
      if (!m) throw new Error("Write a role locator as role=button[name='Send'].");
      const want = m[2] && unquote(m[2]).toLowerCase();
      found = all().filter((el) => role(el) === m[1] && (!want || name(el).toLowerCase().includes(want)));
      const exact = want ? found.filter((el) => name(el).toLowerCase() === want) : [];
      if (exact.length) found = exact;
    } else if (locator.startsWith("text=")) {
      const want = unquote(locator.slice(5)).toLowerCase();
      found = all().filter((el) => (el.innerText || "").toLowerCase().includes(want));
      found = found.filter((el) => !found.some((other) => other !== el && el.contains(other)));
    } else found = [...document.querySelectorAll(locator.startsWith("css=") ? locator.slice(4) : locator)];
    if (found.length === 0) throw new Error(`Nothing matches ${what}.`);
    if (found.length > 1)
      throw new Error(`${found.length} elements match ${what}; use a more specific locator, such as an aria-ref from preview_snapshot.`);
    return found[0];
  };
  const point = (el) => {
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const interactive =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"]),[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[role=combobox],[role=slider]';
  const snapshot = () => {
    for (const el of document.querySelectorAll("[data-plx-ref]")) el.removeAttribute("data-plx-ref");
    const elements = [...document.querySelectorAll(interactive)].filter(visible).slice(0, 200).map((el, i) => {
      const ref = `e${i + 1}`;
      el.setAttribute("data-plx-ref", ref);
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(), role: role(el), name: name(el), selector: `[data-plx-ref="${ref}"]`,
        x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height),
      };
    });
    const outline = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[data-plx-ref]")].filter(visible).map((el) => {
      const ref = el.getAttribute("data-plx-ref");
      const level = /^H(\d)$/.exec(el.tagName);
      const filled = "value" in el && el.tagName !== "BUTTON" && el.value;
      const value = !filled ? "" : secret(el) ? " [filled]" : ` value="${String(el.value).slice(0, 60)}"`;
      const checked = el.checked ? " [checked]" : "";
      return `- ${role(el) ?? el.tagName.toLowerCase()} "${name(el)}"${level ? ` [level=${level[1]}]` : ""}${ref ? ` [ref=${ref}]` : ""}${value}${checked}`;
    });
    return {
      url: location.href, title: document.title, loading: document.readyState !== "complete",
      visibleText: (document.body?.innerText ?? "").slice(0, 16000), interactiveElements: elements,
      accessibilityTree: outline.join("\n"),
    };
  };
  // Every document and shadow root a screenshot shows and this page may read.
  const roots = (root) => {
    const shadows = (root.ownerDocument ?? root).defaultView?.__plxFields?.shadows;
    const inside = (el) => [shadows?.get(el) ?? el.shadowRoot, el.contentDocument].filter(Boolean);
    return [root, ...[...root.querySelectorAll("*")].flatMap(inside).flatMap(roots)];
  };
  // Draws the secret fields the page shows as dots, or leaves out those that have no dots, such as
  // lists, while a screenshot is taken. Through el.style, which a page's CSP allows.
  let masked = [];
  let timer;
  const unmask = () => {
    clearTimeout(timer);
    for (const [el, had, style] of masked) {
      // What was hidden comes back at once, without the page's own transitions.
      el.style.cssText = `${style};transition:none!important`;
      void getComputedStyle(el).opacity;
      el.style.cssText = style;
      // Chrome writes the attribute out only when it's read, and until then can't remove it.
      if (!had && el.hasAttribute("style")) el.removeAttribute("style");
    }
    masked = [];
  };
  const mask = () => {
    unmask();
    // plxd unmasks right after the picture. If it can't, the page mends itself, later than plxd
    // waits for a picture.
    timer = setTimeout(unmask, 40_000);
    for (const el of roots(document).flatMap((root) => [...root.querySelectorAll("input,select,textarea")])) {
      if (el.type === "password" || !el.value || !secret(el)) continue;
      const dots = /^(text|textarea|tel|number|search|email|url)$/.test(el.type);
      masked.push([el, el.hasAttribute("style"), el.style.cssText]);
      el.style.setProperty("transition", "none", "important");
      el.style.setProperty(...(dots ? ["-webkit-text-security", "disc"] : ["opacity", "0"]), "important");
    }
  };
  return { find, point, snapshot, mask, unmask };
})();
