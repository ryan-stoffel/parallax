import type { PullRequest } from "../protocol/generated/protocol";
import { urgency, type Attention } from "./attention";
import { stored } from "./stored";

/** How a View orders the rows in each group. */
export type SortBy = "activity" | "created" | "name" | "status" | "pr";
/** What a View groups its rows by. Needs you sits above every grouping. */
export type GroupBy = "sections" | "repo" | "pr" | "tag" | "none";

/**
 * A named, saved filter of the sidebar (PLX-789): the repos and tags it shows, and how it sorts,
 * groups, nests, and draws its rows.
 */
export interface View {
  id: string;
  name: string;
  /** The repos it shows, as `${hostId}/${repoId}`, or "none" for threads with no repo. Empty shows every one. */
  repos: string[];
  /** The tags a row needs, any or all of them. Empty shows every row. */
  tags: string[];
  tagMode: "any" | "all";
  sort: SortBy;
  group: GroupBy;
  /** Child threads nest under their parent, else they list as rows of their own. */
  nested: boolean;
  /** One line per row. */
  compact: boolean;
}

/** A named group of rows the user files threads and Projects into. */
export interface Section {
  id: string;
  name: string;
}

/**
 * How the user organizes the sidebar: Views, the current one, sections in order, and each row's
 * section and tags, by row key (`${hostId}/${threadOrProjectId}`). ponytail: kept on this computer;
 * sections and tags move to plxd once other clients need them.
 */
export interface Organizer {
  views: View[];
  viewId: string;
  sections: Section[];
  placed: Record<string, string>;
  tags: Record<string, string[]>;
  /** The collapsed groups, by group id. */
  collapsed: string[];
}

export const defaultView: View = {
  id: "all",
  name: "All threads",
  repos: [],
  tags: [],
  tagMode: "any",
  sort: "activity",
  group: "sections",
  nested: true,
  compact: false,
};

/** A first run's organizer: the one View, no sections or tags. */
export const organizerDefaults: Organizer = {
  views: [defaultView],
  viewId: defaultView.id,
  sections: [],
  placed: {},
  tags: {},
  collapsed: [],
};

/** What's stored over the defaults, with every View's missing fields filled in. */
function parse(raw: unknown, fallback: Organizer): Organizer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const next = { ...fallback, ...(raw as Partial<Organizer>) };
  const views = Array.isArray(next.views) ? next.views.map((v) => ({ ...defaultView, ...v })) : [];
  return { ...next, views: views.length ? views : [defaultView] };
}

export const organizer = stored("parallax:organizer", organizerDefaults, parse);

/** Changes the organizer with `change`, applied to what's stored now. */
export const organize = (change: (o: Organizer) => Partial<Organizer>) => {
  const now = organizer.get();
  organizer.set({ ...now, ...change(now) });
};

/** The current View, or the first when the current one is gone. */
export const currentView = (o: Organizer): View =>
  o.views.find((v) => v.id === o.viewId) ?? o.views[0]!;

/** Changes the current View. */
export const updateView = (change: Partial<View>) =>
  organize((o) => {
    const id = currentView(o).id;
    return { views: o.views.map((v) => (v.id === id ? { ...v, ...change } : v)) };
  });

/** A new id for a View or section. */
export const newId = () => crypto.randomUUID();

/** Every tag in use, sorted. */
export const allTags = (o: Organizer) => [...new Set(Object.values(o.tags).flat())].sort();

/** Whether a row with repo `repoKey` (undefined for no repo) and `tags` is in `view`. */
export function inView(view: View, repoKey: string | undefined, tags: readonly string[]) {
  if (view.repos.length && !view.repos.includes(repoKey ?? "none")) return false;
  if (!view.tags.length) return true;
  return view.tagMode === "all"
    ? view.tags.every((t) => tags.includes(t))
    : view.tags.some((t) => tags.includes(t));
}

/**
 * Whether a row titled `title` with `tags` matches search `q`: each word in its title, and each
 * `#word` the start of one of its tags.
 */
export function matchesSearch(q: string, title: string, tags: readonly string[]) {
  const t = title.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) =>
      w.startsWith("#")
        ? tags.some((tag) => tag.toLowerCase().startsWith(w.slice(1)))
        : t.includes(w),
    );
}

/** A row's pull request status, most urgent first: the order PR status sorts and groups by. */
export const prStatuses = [
  "failing",
  "review",
  "open",
  "draft",
  "merged",
  "closed",
  "none",
] as const;
export type PrStatus = (typeof prStatuses)[number];
export const prStatusNames: Record<PrStatus, string> = {
  failing: "Checks failing",
  review: "Review requested",
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
  none: "No pull request",
};

/** The most urgent status of a row's linked pull requests, as read; none while none is read. */
export function prStatus(prs: readonly (PullRequest | undefined)[]): PrStatus {
  const each = prs.flatMap((pr): PrStatus[] => {
    if (!pr) return [];
    if (pr.state !== "open") return [pr.state];
    if (pr.draft) return ["draft"];
    if (pr.checksState === "failed") return ["failing"];
    return [pr.reviewRequests.length ? "review" : "open"];
  });
  return prStatuses.find((s) => each.includes(s)) ?? "none";
}

/** What a View sorts a row by. */
export interface Sortable {
  title: string;
  /** When it was last active. */
  at: string;
  created: string;
  attention: Attention;
  pr: PrStatus;
}

/** `view.sort`'s order, with the most recently active first among equals. */
export function compareRows(sort: SortBy) {
  const recent = (a: Sortable, b: Sortable) => Date.parse(b.at) - Date.parse(a.at);
  const by: Record<SortBy, (a: Sortable, b: Sortable) => number> = {
    activity: () => 0,
    created: (a, b) => Date.parse(b.created) - Date.parse(a.created),
    name: (a, b) => a.title.localeCompare(b.title),
    status: (a, b) => urgency.indexOf(a.attention) - urgency.indexOf(b.attention),
    pr: (a, b) => prStatuses.indexOf(a.pr) - prStatuses.indexOf(b.pr),
  };
  return (a: Sortable, b: Sortable) => by[sort](a, b) || recent(a, b);
}
