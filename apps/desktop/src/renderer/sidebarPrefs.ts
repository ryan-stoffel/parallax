import { merged, stored } from "./stored";

/** How many archived threads a page lists, and how many Show more adds. */
export const archivePageSize = 25;

/**
 * Sidebar behavior kept on this computer (0033), set in Settings › Appearance › Sidebar. Both
 * default to the sections: a Working drawer while a thread runs, and archived threads a page at a
 * time. Off is the earlier list.
 */
export type SidebarPrefs = {
  /** While a top-level thread is working, list it and its children under Working. */
  workingSection: boolean;
  /** List archived threads `archivePageSize` at a time. */
  pageArchived: boolean;
};

export const sidebarDefaults: SidebarPrefs = {
  workingSection: true,
  pageArchived: true,
};

export const sidebarPrefs = stored("parallax.sidebar", sidebarDefaults, merged);

/** The sidebar's pages that Settings › Appearance › Sidebar shows or leaves under More (0090). New thread, Search, and More always show. */
export type NavRow = "projects" | "pullRequests" | "issues" | "usage";

/** Projects shows by default; Pull requests, Issues, and Usage wait under More until chosen. */
export const navDefaults: Record<NavRow, boolean> = {
  projects: true,
  pullRequests: false,
  issues: false,
  usage: false,
};

export const sidebarNav = stored("parallax.sidebarNav", navDefaults, merged);

/**
 * Pinned Projects and orchestrator threads, by `<host>/<id>`, in the order pinned (0090). They list
 * in the Traditional sidebar's Pinned section, Projects first, and the Projects page filters by them.
 */
export const pinnedProjects = stored<string[]>("parallax.pinnedProjects", [], (raw, fallback) =>
  Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : fallback,
);

/** Pins project `key`, or unpins it if it's pinned. */
export function togglePinnedProject(key: string) {
  const pins = pinnedProjects.get();
  pinnedProjects.set(pins.includes(key) ? pins.filter((k) => k !== key) : [...pins, key]);
}

/**
 * How much of the sidebar shows (0111): all of it, a rail of icons (the pinned orchestrator
 * threads, and the lists of the rest), or none of it.
 */
export type SidebarView = "full" | "rail" | "hidden";

const collapsedViews = ["rail", "hidden"] as const;

/** The sidebar's view, kept on this computer. */
export const sidebarView = stored<SidebarView>("parallax.sidebarView", "full", (raw, fallback) =>
  raw === "full" || collapsedViews.some((v) => v === raw) ? (raw as SidebarView) : fallback,
);

/** What the full sidebar collapses to with its button or Mod+S: the collapsed view last chosen. */
export const sidebarCollapsed = stored<Exclude<SidebarView, "full">>(
  "parallax.sidebarCollapsed",
  "hidden",
  (raw, fallback) => collapsedViews.find((v) => v === raw) ?? fallback,
);

/** Shows the sidebar as `view`, remembering a collapsed one for the next collapse. */
export function setSidebarView(view: SidebarView) {
  if (view !== "full") sidebarCollapsed.set(view);
  sidebarView.set(view);
}

/** Collapses the full sidebar, or shows a collapsed one in full. */
export const toggleSidebar = () =>
  setSidebarView(sidebarView.get() === "full" ? sidebarCollapsed.get() : "full");

/**
 * Which sidebar shows (0094). Inbox, the default, is 0087's: the search box and its buttons in its
 * head and the threads as one list, most recently active first. Traditional has 0090's head (New
 * thread, Search, and Projects as rows, and Pinned projects) and lists the threads in a folder per
 * repo. Settings › Appearance › Sidebar switches it.
 */
export type SidebarMode = "inbox" | "traditional";

/**
 * A stored mode, read from any name it had: Classic is Inbox, and Beta and Folders, the two with
 * 0090's head, are Traditional.
 */
export function readMode(raw: unknown): SidebarMode | undefined {
  if (raw === "inbox" || raw === "classic") return "inbox";
  if (raw === "traditional" || raw === "beta" || raw === "folders") return "traditional";
  return undefined;
}

/** The mode before 0094, when the new sidebar was Settings › Beta's switch: on reads as Traditional. */
export function legacyMode(): SidebarMode {
  try {
    return localStorage.getItem("parallax.beta.newSidebar") === "true" ? "traditional" : "inbox";
  } catch {
    return "inbox";
  }
}

/** The sidebar's mode, kept on this computer. */
export const sidebarMode = stored<SidebarMode>(
  "parallax.sidebarMode",
  legacyMode(),
  (raw, fallback) => readMode(raw) ?? fallback,
);
