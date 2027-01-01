// The app's screens and what each opens with, for typed navigation, and the sidebar's controls.
import { NavigationContainerRefContext, useNavigation, type NavigatorScreenParams } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { t } from "i18next";
import { createContext, useContext } from "react";

import type { SettingsPage } from "./settingsLogic";

/** The main stack: the main view, what pushes over it, and the sheets. */
export type Screens = {
  /** `instant`: shown without a transition, as a new thread its page started becomes. */
  Thread: { hostId: string; runId: string; instant?: boolean };
  ThreadDetails: { hostId: string; runId: string };
  /** A thread's changes, across every turn or for one, as a sheet. */
  ThreadChanges: { hostId: string; runId: string };
  /** A pull request, pushed over its thread, or inside the Pull requests sheet. */
  PullRequest: { hostId: string; runId: string; url: string };
  /** An orchestrator's inbox, as a sheet over its chat. */
  OrchestratorInbox: { hostId: string; orchestrator: string };
  /** The repository, then computer, picker for a new thread, as a sheet. */
  NewThread: undefined;
  /** A new orchestrator's form, as a sheet over the picker. */
  NewOrchestrator: undefined;
  /** A new thread's page, the app's home: with no params, where the last new thread started. */
  StartThread: { hostId?: string; groupId?: string } | undefined;
  /** Search every thread, as a sheet. */
  Search: undefined;
  /** A thread's folder to browse, as a sheet. */
  ThreadFiles: { hostId: string; runId: string };
  /** Settings, as a sheet that pushes its pages inside itself. */
  Settings: NavigatorScreenParams<SettingsScreens> | undefined;
  /** Every pull request, as a sheet that pushes each one inside itself. */
  PullRequests: NavigatorScreenParams<PullRequestScreens> | undefined;
  /** Every Project, as a sheet that pushes each one inside itself. */
  Projects: NavigatorScreenParams<ProjectScreens> | undefined;
};

/** The Settings sheet's pages. */
export type SettingsScreens = {
  /** The sections, as the desktop's Settings lists them. */
  SettingsHome: undefined;
  /** A section of this phone's own settings. */
  PhoneSettings: { page: PhonePage };
  /** The app's version and links. */
  About: undefined;
  /** This phone's connection events, to read or copy. */
  ConnectionLog: undefined;
  Usage: undefined;
  /** The Parallax account, as the desktop's Account dialog has it. */
  Account: undefined;
  Computer: { id: string };
  /** An account computer's routes, on this phone. */
  ComputerRoutes: { id: string };
  ComputerSettings: { id: string; page: SettingsPage };
  Provider: { id: string; instance: string };
  AddComputer: undefined;
};

/** This phone's own settings pages: General (notifications) and Appearance. */
export type PhonePage = "general" | "appearance";

/** The Pull requests sheet's pages. */
export type PullRequestScreens = {
  PullRequestList: undefined;
  PullRequest: Screens["PullRequest"];
};

/** The Projects sheet's pages. `id` is a Project on computer `hostId`. */
export type ProjectScreens = {
  ProjectList: undefined;
  Project: { hostId: string; id: string };
  /** A Project's instructions, in a text editor. */
  ProjectInstructions: { hostId: string; id: string };
};

/**
 * Every route by name. A screen navigates by name, and the nearest stack with that name takes it,
 * so a screen needn't know which stack holds it.
 */
type AllScreens = Screens & SettingsScreens & PullRequestScreens & ProjectScreens;

export const useNav = () => useNavigation<NativeStackNavigationProp<AllScreens>>();

/** What the main view can show: a thread, or a new thread's page. */
export type Main =
  | { name: "Thread"; params: Screens["Thread"] }
  | { name: "StartThread"; params?: Screens["StartThread"] };

/**
 * The sidebar (App.tsx): how to open and close it, whether it's on screen, its rows' width, and whether
 * the window is `wide` enough that it always sits beside the main view. `runId` is the main view's
 * thread, when it shows one. `rail`: its buttons go down the window's right edge (`sidebarLayout`).
 */
export const SidebarControl = createContext<{
  open: () => void;
  close: () => void;
  shown: boolean;
  wide: boolean;
  rail: boolean;
  width: number;
  runId?: string;
}>({ open: () => {}, close: () => {}, shown: false, wide: false, rail: false, width: 0 });

/** The narrowest window, in points, that keeps the sidebar beside the main view. */
const WIDE = 700;
/** The narrowest right inset, in points, with room for buttons: a folded iPhone Duo's, under its clock. */
const RAIL = 70;

/**
 * The sidebar's place in a window `width` points wide, with a `right` inset: a column on an iPad and
 * an unfolded iPhone Duo, else a screen of its own. It goes by the window, not the device, since an
 * iPad's can be narrow and an iPhone Duo changes its own as it folds.
 */
export const sidebarLayout = (width: number, right: number) =>
  width >= WIDE ? { wide: true, rail: false, width: 340 } : { wide: false, rail: right >= RAIL, width };

/**
 * The main stack's state, now. The sidebar is outside that stack, where `useNav().getState()` doesn't
 * have it until something first navigates.
 */
export function useMainState() {
  const root = useContext(NavigationContainerRefContext);
  return () => root?.getRootState();
}

/**
 * Makes `route` the main view, with no back stack of threads, as Claude's app has none. The
 * sidebar closes when the main view changes; showing the one already there just closes it.
 */
export function useShow() {
  const nav = useNav();
  const mainState = useMainState();
  const { close } = useContext(SidebarControl);
  return (route: Main) => {
    const state = mainState();
    const now = state?.routes[0];
    // The same screen of the same thread or page, whatever else its params carry (`instant`).
    const key = (params?: object) => {
      const { hostId, runId, groupId } = (params ?? {}) as { hostId?: string; runId?: string; groupId?: string };
      return `${hostId}/${runId}/${groupId}`;
    };
    const same = state?.index === 0 && now?.name === route.name && key(now.params) === key(route.params);
    if (same) close();
    else nav.reset({ index: 0, routes: [route] });
  };
}

/** "now", "5m", "3h", "2d": how long ago `iso` was, as the desktop's sidebar says it. */
export function ago(iso: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t("now");
  if (minutes < 60) return t("{{minutes}}m", { minutes });
  return minutes < 1440
    ? t("{{hours}}h", { hours: Math.floor(minutes / 60) })
    : t("{{days}}d", { days: Math.floor(minutes / 1440) });
}
