// Runs before a page's scripts, in every frame of an agent's tab (PLX-1962): remembers which fields
// have been password fields, so one the page switches to type=text to show it still counts.
(() => {
  if (window.__plxFields?.document === document) return;
  const seen = new WeakSet();
  // Some pages swap in a second input to show the password, usually with the same name or id.
  const names = new Set();
  // Each host's shadow root, closed ones too, which only attachShadow hands out.
  const shadows = new WeakMap();
  const remember = (el) => {
    seen.add(el);
    for (const name of [el.name, el.id]) if (name) names.add(name);
  };
  const sweep = (node) => {
    if (node.type === "password") remember(node);
    node.querySelectorAll?.("[type=password i]").forEach(remember);
  };
  const observer = new MutationObserver((records) => {
    for (const { type, target, oldValue, addedNodes, removedNodes } of records) {
      if (type === "childList") [...addedNodes, ...removedNodes].forEach(sweep);
      else if (target.type === "password" || oldValue?.toLowerCase() === "password") remember(target);
    }
  });
  const watch = (root) => {
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ["type"], attributeOldValue: true });
    sweep(root);
  };
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    shadows.set(this, root);
    watch(root);
    return root;
  };
  // Shadow roots written in the HTML don't go through attachShadow.
  const declared = (root) => {
    for (const { shadowRoot } of root.querySelectorAll("*")) {
      if (!shadowRoot) continue;
      watch(shadowRoot);
      declared(shadowRoot);
    }
  };
  watch(document);
  declared(document);
  document.addEventListener("DOMContentLoaded", () => declared(document));
  Object.defineProperty(window, "__plxFields", { value: { document, seen, names, shadows }, configurable: true });
})();
