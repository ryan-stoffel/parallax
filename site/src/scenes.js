// Where each scene goes, and its code, which is a file of its own so that a page gets only what it shows.
// They are in the order they are painted: the cable's ends go behind the bar and the laptop. `hangs` is the
// scene that one can't be drawn without.
export const SCENES = [
  { at: "#cable", hangs: "#keys", load: async () => (await import("./cable.js")).cable },
  { at: "#keys", load: async () => (await import("./hero.js")).hero },
  { at: "#devices", load: async () => (await import("./desk.js")).desk },
  { at: "#fan", load: async () => (await import("./cards.js")).cards },
  { at: "#turn", load: async () => (await import("./things.js")).review },
  { at: "#tilt", within: "#phone", load: async () => (await import("./things.js")).phones },
  { at: "#floor", load: async () => (await import("./things.js")).machines },
  { at: "#globe", load: async () => (await import("./globe.js")).globe },
  { at: "#wire", load: async () => (await import("./relay.js")).relay },
  { at: "#flip", load: async () => (await import("./things.js")).counter },
  { at: "#chip", load: async () => (await import("./things.js")).chip },
  { at: "#sky", within: "#sky", load: async () => (await import("./sky.js")).sky },
  { at: "#board", load: async () => (await import("./board.js")).board },
  { at: "#deck", load: async () => (await import("./deck.js")).deck }, // the docs' home has only this one
];
/** The laptop behind the terminal's dialog, which has the canvas to itself while it is open. */
export const BENCH = { at: "#bench", load: async () => (await import("./install.js")).install };
