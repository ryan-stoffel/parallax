// The app: sign in, then onboarding until a computer is found, then the shell Claude's app has.
// The main view is always one thread, or a new thread's page, with no back stack of threads. A
// swipe right anywhere on it, or its header's sidebar button, slides the sidebar (SidebarTabs.tsx)
// in from the left, pushing the main view along; a wide window keeps the sidebar beside it. Search,
// Settings, the pull requests, and the Projects rise as sheets up to just below the notch that drag
// away. Settings, the pull requests, and the Projects each hold their own stack, so what they open
// changes the sheet's content in place, with a back chevron.
// The connections, thread lists, and transcripts are the desktop renderer's (fleet.tsx).
import {
  CommonActions,
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  getActionFromState,
  getStateFromPath,
  NavigationContainer,
  type LinkingOptions,
} from "@react-navigation/native";
import { createNativeStackNavigator, type NativeStackNavigationOptions } from "@react-navigation/native-stack";
import * as Haptics from "expo-haptics";
import i18next, { t } from "i18next";
import { ChevronLeft, Info, X } from "lucide-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { AppState, Linking, StatusBar, StyleSheet, useColorScheme, useWindowDimensions, View } from "react-native";
import { Drawer, useDrawerProgress } from "react-native-drawer-layout";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedStyle } from "react-native-reanimated";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { newGuestMessages } from "../../desktop/src/renderer/guestLinks";
import { AccountProvider, SignIn, useAccount } from "./Account";
import { AccountHosts } from "./accountHosts";
import { AccountScreen } from "./AccountScreen";
import { Dialogs } from "./Dialogs";
import { useFleet, FleetProvider, type Computer } from "./fleet";
import { GlassButton, SidebarIcon } from "./Glass";
import { loadSetup, saveSetup, type Setup } from "./machines";
import { SidebarControl, sidebarLayout, type ProjectScreens, type PullRequestScreens, type Screens, type SettingsScreens } from "./nav";
import { NewThreadScreen, StartThreadScreen } from "./NewThread";
import { NewOrchestratorScreen } from "./NewOrchestrator";
import { Loading, Onboarding } from "./Onboarding";
import { ProjectInstructionsScreen, ProjectList, ProjectScreen } from "./Projects";
import { PullRequestList, PullRequestScreen } from "./PullRequests";
import { holdAlerts, phaseOf } from "./alerts";
import {
  applySealedPushes,
  lastReply,
  notify,
  onOpened,
  registerWithRelay,
  setNotifiesFor,
  showThreadStatus,
  type Notice,
} from "./push";
import { holdTap } from "./tapped";
import { threadStatus } from "./threadStatus";
import { startLanguage } from "./language";
import { LightboxHost } from "./Lightbox";
import { OrchestratorInboxScreen } from "./OrchestratorInbox";
import { PHONE } from "./phone";
import { getPrefs } from "./prefs";
import { SearchScreen } from "./Search";
import { ThreadFilesScreen } from "./ThreadFiles";
import { AboutScreen, AddComputerScreen, ComputerScreen, ConnectionLogScreen, phonePages, PhoneSettingsScreen, SettingsScreen } from "./Settings";
import { ComputerRoutesScreen } from "./SettingsRoutes";
import { ComputerSettingsScreen } from "./SettingsComputer";
import { ProviderScreen } from "./SettingsProviders";
import { Sidebar } from "./SidebarTabs";
import { ThreadChangesScreen } from "./ThreadChanges";
import { ThreadDetailsScreen } from "./ThreadDetails";
import { dark, light, type Colors } from "./theme";
import { ThreadScreen } from "./Thread";
import { Icon, useColors } from "./ui";
import { UsageScreen } from "./Usage";

const Stack = createNativeStackNavigator<Screens>();
const SettingsStack = createNativeStackNavigator<SettingsScreens>();
const PullRequestStack = createNativeStackNavigator<PullRequestScreens>();
const ProjectStack = createNativeStackNavigator<ProjectScreens>();
const nav = createNavigationContainerRef<Screens>();

/**
 * The main view's header button that opens the sidebar: a sidebar's mark in a glass circle. A wide
 * window needs none.
 */
function SidebarButton() {
  const c = useColors();
  const { open, wide } = useContext(SidebarControl);
  if (wide) return null;
  return (
    <GlassButton label={t("Open sidebar")} onPress={open}>
      <SidebarIcon color={c.foreground} />
    </GlassButton>
  );
}

/**
 * The main view's header: no title and no line, with only the glass sidebar button on the left
 * (the back button when something is pushed over it) and the thread's own glass menu on the right.
 * A new thread's page makes it transparent itself (NewThread.tsx).
 */
const mainHeader: NativeStackNavigationOptions = {
  title: "",
  headerLeft: ({ canGoBack }) => (canGoBack ? null : <SidebarButton />),
  headerLeftBackgroundVisible: false,
  headerShadowVisible: false,
};

/** A sheet's clear header with no line, its buttons our own glass circles, on the sheet's background. */
const clearHeader = (c: Colors): NativeStackNavigationOptions => ({
  headerTransparent: true,
  headerShadowVisible: false,
  headerLeftBackgroundVisible: false,
  headerRightBackgroundVisible: false,
  contentStyle: { backgroundColor: c.background },
});

/**
 * Every sheet's look, as Claude's app raises Search and Settings: up to just below the notch, a
 * grabber that drags it away, and the clear header.
 * A form sheet sizes only the scroll view at the root of its screen (react-native-screens), so
 * each such screen is a scroll view, or a header view then one, with
 * `contentInsetAdjustmentBehavior="automatic"`, which keeps its rows clear of the header and the
 * home indicator. A sheet with its own stack (Settings, Pull requests, Projects) hides this header
 * and shows its pages' own.
 */
const sheet = (c: Colors): NativeStackNavigationOptions => ({
  presentation: "formSheet",
  sheetAllowedDetents: [1],
  sheetGrabberVisible: true,
  ...clearHeader(c),
});

/**
 * A page inside a sheet's own stack: the sheet's clear header with no line, a glass back chevron
 * that returns to the page under it, and the sheet's background. Each screen is a scroll view
 * with `contentInsetAdjustmentBehavior="automatic"`, which keeps its rows clear of the header and
 * the home indicator.
 */
const inSheet =
  (c: Colors) =>
  ({ navigation }: { navigation: { goBack: () => void } }): NativeStackNavigationOptions => ({
    ...clearHeader(c),
    ...back({ navigation }),
  });

/** A sheet's glass close button. */
function CloseButton({ onPress }: { onPress: () => void }) {
  return (
    <GlassButton label={t("Close")} onPress={onPress}>
      <Icon icon={X} size={20} />
    </GlassButton>
  );
}

/** A glass back chevron, which returns to the page or sheet under this one. */
const back = ({ navigation }: { navigation: { goBack: () => void } }): NativeStackNavigationOptions => ({
  headerLeft: () => (
    <GlassButton label={t("Back")} onPress={() => navigation.goBack()}>
      <Icon icon={ChevronLeft} size={22} />
    </GlassButton>
  ),
});

/** Whether `m`'s threads are known now. A list still loading would look like every run starting over. */
const current = (m: Computer) => m.connectedNow && !m.view.loading;

/** The thread a tapped notification is about, until it opens as the main view. Kept outside
 *  `Alerts`, so mounting that again, as a new language does, doesn't open the last one again. */
const taps = holdTap(
  () => nav.isReady(),
  (hostId, runId) => nav.reset({ index: 0, routes: [{ name: "Thread", params: { hostId, runId } }] }),
);

/**
 * Posts `notice` for a thread, unless its switch is off or it's out of sight now, such as on a
 * computer that dropped during the hold, whose thread may have gone on since: plxd's push covers
 * it. A guest's message needs the user, so it has that switch.
 */
async function tell(computers: Computer[], hostId: string, runId: string, notice: Notice) {
  const m = computers.find((c) => c.machine.id === hostId);
  const alert = notice === "guest" ? "needsYou" : notice;
  if (!m || !current(m) || !getPrefs().notify[alert]) return;
  const { state } = m.view;
  if (!state.threads.some((t) => t.id === runId && !t.archived)) return;
  const title = state.titles[runId] ?? t("A thread");
  notify(notice, hostId, runId, title, alert === "needsYou" ? undefined : await lastReply(hostId, runId));
}

/**
 * Notifies when a thread on any computer starts needing the user, or finishes or fails and stays
 * that way, and opens the thread a tapped notification is about. At launch it gives Parallax
 * Relay this phone's push token, so it's notified while the app is closed too.
 */
function Alerts() {
  const { computers } = useFleet();
  const { accessToken } = useAccount();
  const latest = useRef(computers);
  latest.current = computers;
  const [alerts] = useState(() =>
    holdAlerts((hostId, runId, alert) => void tell(latest.current, hostId, runId, alert)),
  );

  // By computer: the guests' messages (0108) already told about, once plxd has listed them.
  const [guests] = useState(() => new Map<string, ReadonlySet<string>>());
  useEffect(() => {
    for (const m of computers) {
      const { state } = m.view;
      if (!current(m) || !state.guests) continue;
      const { seen, threads } = newGuestMessages(guests.get(m.machine.id), state.guests);
      guests.set(m.machine.id, seen);
      for (const runId of threads)
        void tell(latest.current, m.machine.id, runId, "guest");
    }
  }, [computers, guests]);

  for (const m of computers) {
    if (!current(m)) continue;
    const { state } = m.view;
    for (const t of state.threads) {
      if (t.archived) continue;
      const asks = state.approvals[t.id]?.items.filter((i) => i.kind === "approval" && !i.resolved).length ?? 0;
      alerts.see(m.machine.id, t.id, phaseOf(state.runs[t.id], asks, t.id in state.waiting));
    }
  }

  const status = threadStatus(computers);
  const statusKey = JSON.stringify(status);
  useEffect(() => showThreadStatus(status), [statusKey]);
  // Coming to the front too: the extension may have changed what's kept while the app was away.
  const latestStatus = useRef(status);
  latestStatus.current = status;
  useEffect(() => {
    const listener = AppState.addEventListener("change", (next) => {
      if (next === "active") showThreadStatus(latestStatus.current);
    });
    return () => listener.remove();
  }, []);
  useEffect(() => applySealedPushes(), []);

  useEffect(() => () => alerts.clear(), [alerts]);
  useEffect(() => {
    setNotifiesFor((runId) => latest.current.some((m) => current(m) && m.view.state.threads.some((t) => t.id === runId)));
    return () => setNotifiesFor(() => false);
  }, []);
  useEffect(() => void registerWithRelay(accessToken), []);
  // A push from an account computer this phone has opens its thread at once, and the thread's
  // screen says the computer is connecting. Any other push waits for a computer that lists its
  // thread, which each change to the computers may bring.
  useEffect(() => taps.check(computers));
  useEffect(() => nav.addListener("ready", () => taps.check(latest.current)), []);
  useEffect(() => onOpened((tapped) => taps.tap(tapped, latest.current)), []);
  return null;
}

/** The link that opens the sidebar, the threads view, over whatever the main view shows. */
const THREADS = "parallax://threads";

/**
 * Links into the app: `parallax://threads` opens the sidebar, and `prs`, `projects`, `usage`,
 * `settings`, and `search` their sheets; `parallax://thread/<computer>/<thread>` a thread, its
 * details at `details/<computer>/<thread>`, a computer's settings at `computer/<computer>` and its
 * pages at `computer/<computer>/<page>`, a Project at `project/<computer>/<project>`, and a
 * thread's pull request at `parallax://pr/<computer>/<thread>?url=<its URL>`; a new thread's picker
 * at `new` and its page at `new/<computer>/<repo>`. A thread or a new thread's page becomes the
 * main view. A link to a page of the Settings or Projects sheet opens it inside the sheet, over the
 * sheet's first page.
 */
const linking: LinkingOptions<Screens> = {
  prefixes: ["parallax://"],
  config: {
    // A link to a sheet opens it over a new thread's page, so closing it leaves a main view.
    initialRouteName: "StartThread",
    screens: {
      Thread: "thread/:hostId/:runId",
      ThreadDetails: "details/:hostId/:runId",
      PullRequest: "pr/:hostId/:runId",
      PullRequests: { initialRouteName: "PullRequestList", screens: { PullRequestList: "prs" } },
      Projects: { initialRouteName: "ProjectList", screens: { ProjectList: "projects", Project: "project/:hostId/:id" } },
      Settings: {
        initialRouteName: "SettingsHome",
        screens: {
          SettingsHome: "settings",
          Usage: "usage",
          Account: "account",
          Computer: "computer/:id",
          ComputerSettings: "computer/:id/:page",
        },
      },
      Search: "search",
      NewThread: "new",
      StartThread: "new/:hostId/:groupId",
    },
  },
  // A launch: a thread or a new thread's page is the main view alone, with nothing to go back to.
  getStateFromPath(path, options) {
    const state = getStateFromPath(path, options);
    const route = state?.routes[state.routes.length - 1];
    return route && (route.name === "Thread" || route.name === "StartThread")
      ? { routes: [{ name: route.name, params: route.params }] }
      : state;
  },
  // An open app: a thread or a new thread's page becomes the main view, and anything else opens
  // over it, a sheet's page inside its sheet. The link's state starts at `initialRouteName`, so
  // its own screen is the last.
  getActionFromState(state, options) {
    const route = state.routes[state.routes.length - 1];
    if (!route) return undefined;
    return route.name === "Thread" || route.name === "StartThread"
      ? CommonActions.reset({ index: 0, routes: [{ name: route.name, params: route.params }] })
      : getActionFromState(state, options);
  },
};

/**
 * The sidebar around the main stack. A swipe right anywhere on the main view opens it, and a
 * swipe left or a tap on the main view closes it, while the main view is at its root; a screen
 * pushed over it swipes back instead. A new main view closes it. In a wide window it's a column
 * that stays.
 */
function Shell({ children }: { children: React.ReactNode }) {
  const c = useColors();
  const scheme = useColorScheme();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const opened = useRef(false);
  const [depth, setDepth] = useState(0);
  const [runId, setRunId] = useState<string>();
  const root = useRef<string>(undefined);
  const { wide, width: drawerWidth } = sidebarLayout(width);

  const toggle = (next: boolean) => {
    if (next && !opened.current) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      if (nav.isReady()) root.current = nav.getRootState()?.routes[0]?.key;
    }
    opened.current = next;
    setOpen(next);
  };

  useEffect(() => {
    void Linking.getInitialURL().then((url) => url === THREADS && toggle(true));
    const sub = Linking.addEventListener("url", ({ url }) => url === THREADS && toggle(true));
    // The stack's root changing is a new main view, which closes the sidebar.
    const unsubscribe = nav.addListener("state", ({ data }) => {
      const main = data.state?.routes[0];
      const key = main?.key;
      setRunId((main?.params as { runId?: string } | undefined)?.runId);
      if (opened.current && key !== root.current) toggle(false);
      root.current = key;
      setDepth(data.state?.index ?? 0);
    });
    return () => {
      sub.remove();
      unsubscribe();
    };
  }, []);

  return (
    <SidebarControl
      value={{ open: () => toggle(true), close: () => toggle(false), shown: open || wide, wide, width: drawerWidth, runId }}
    >
      <StatusBar barStyle={scheme === "dark" ? "light-content" : "dark-content"} />
      <Drawer
        open={open}
        onOpen={() => toggle(true)}
        onClose={() => toggle(false)}
        drawerType={wide ? "permanent" : "slide"}
        drawerStyle={{ width: drawerWidth, backgroundColor: c.background }}
        // The dim is the main view's own (`Rounded`), so it rounds with it; the overlay only closes.
        overlayStyle={{ backgroundColor: "transparent" }}
        style={{ backgroundColor: c.background }}
        overlayAccessibilityLabel={t("Close sidebar")}
        swipeEnabled={depth === 0}
        swipeEdgeWidth={width}
        // Closed, only a swipe right opens it, so a swipe left still scrolls what's under it. Open,
        // only the main view's strip closes it, so a thread's row can still swipe to archive.
        configureGestureHandler={(pan) =>
          open
            ? pan.activeOffsetX(-5).failOffsetX(5).hitSlop({ right: 0, width: width - drawerWidth })
            : pan.activeOffsetX(5).failOffsetX(-5)
        }
        renderDrawerContent={() => <Sidebar />}
      >
        {/* One tree in both, so folding an iPhone Duo keeps the main view as it was. */}
        <Rounded wide={wide} dim={scheme === "dark" ? "rgba(0, 0, 0, 0.5)" : "rgba(14, 12, 40, 0.18)"}>
          {children}
        </Rounded>
      </Drawer>
    </SidebarControl>
  );
}

/** The main view's corners, slid aside. */
const ROUND = 48;

/**
 * The main view, whose corners round as the sidebar slides it aside, as the screen's own are, and
 * which dims as it goes. Beside a `wide` window's sidebar it does neither, and a line parts them.
 */
function Rounded({ wide, dim, children }: { wide: boolean; dim: string; children: React.ReactNode }) {
  const c = useColors();
  const progress = useDrawerProgress();
  const round = useAnimatedStyle(() => ({ borderRadius: wide ? 0 : interpolate(progress.value, [0, 1], [0, ROUND]) }), [wide]);
  const shade = useAnimatedStyle(() => ({ opacity: wide ? 0 : progress.value }), [wide]);
  return (
    <Animated.View
      style={[
        { flex: 1, overflow: "hidden", borderCurve: "continuous" },
        wide && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: c.border },
        round,
      ]}
    >
      {children}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade, { backgroundColor: dim, borderColor: c.border }, shade]} />
    </Animated.View>
  );
}

/**
 * The Settings sheet: the sections, with a close and an About button, and every page they open,
 * pushed inside the sheet.
 */
function SettingsSheet() {
  const c = useColors();
  return (
    <SettingsStack.Navigator screenOptions={inSheet(c)}>
      <SettingsStack.Screen
        name="SettingsHome"
        component={SettingsScreen}
        options={({ navigation }) => ({
          title: t("Settings"),
          headerLeft: () => <CloseButton onPress={() => navigation.goBack()} />,
          headerRight: () => (
            <GlassButton label={t("About Parallax")} onPress={() => navigation.navigate("About")}>
              <Icon icon={Info} size={20} />
            </GlassButton>
          ),
        })}
      />
      <SettingsStack.Screen
        name="PhoneSettings"
        component={PhoneSettingsScreen}
        options={({ route }) => ({ title: t(phonePages[route.params.page]) })}
      />
      <SettingsStack.Screen name="Account" component={AccountScreen} options={{ title: t("Account") }} />
      <SettingsStack.Screen name="About" component={AboutScreen} options={{ title: t("About") }} />
      <SettingsStack.Screen
        name="ConnectionLog"
        component={ConnectionLogScreen}
        options={{ title: t("Connection log") }}
      />
      {/* Its refresh button is the screen's own (Usage.tsx). */}
      <SettingsStack.Screen name="Usage" component={UsageScreen} options={{ title: t("Usage") }} />
      <SettingsStack.Screen name="Computer" component={ComputerScreen} />
      <SettingsStack.Screen name="ComputerRoutes" component={ComputerRoutesScreen} options={{ title: t("Routes") }} />
      <SettingsStack.Screen name="ComputerSettings" component={ComputerSettingsScreen} />
      <SettingsStack.Screen name="Provider" component={ProviderScreen} />
      {/* Its screen doesn't keep clear of a clear header, so its header is solid, on the sheet's background. */}
      <SettingsStack.Screen
        name="AddComputer"
        component={AddComputerScreen}
        options={{ title: "", headerTransparent: false, headerStyle: { backgroundColor: c.background } }}
      />
    </SettingsStack.Navigator>
  );
}

/** The Pull requests sheet: the list, with a close button, and each pull request, pushed inside it. */
function PullRequestsSheet() {
  const c = useColors();
  return (
    <PullRequestStack.Navigator screenOptions={inSheet(c)}>
      <PullRequestStack.Screen
        name="PullRequestList"
        component={PullRequestList}
        options={({ navigation }) => ({
          title: t("Pull requests"),
          headerLeft: () => <CloseButton onPress={() => navigation.goBack()} />,
        })}
      />
      <PullRequestStack.Screen name="PullRequest" component={PullRequestScreen} />
    </PullRequestStack.Navigator>
  );
}

/**
 * The Projects sheet: the list, with a close button, and each Project and its instructions, pushed
 * inside it. The list's plus and each Project's title are their screens' own (Projects.tsx).
 */
function ProjectsSheet() {
  const c = useColors();
  return (
    <ProjectStack.Navigator screenOptions={inSheet(c)}>
      <ProjectStack.Screen
        name="ProjectList"
        component={ProjectList}
        options={({ navigation }) => ({
          title: t("Projects"),
          headerLeft: () => <CloseButton onPress={() => navigation.goBack()} />,
        })}
      />
      <ProjectStack.Screen name="Project" component={ProjectScreen} />
      <ProjectStack.Screen name="ProjectInstructions" component={ProjectInstructionsScreen} options={{ title: t("Instructions") }} />
    </ProjectStack.Navigator>
  );
}

function Main({ setup, accounts }: { setup: Setup; accounts?: AccountHosts }) {
  const { accessToken } = useAccount();
  const scheme = useColorScheme();
  const c = scheme === "dark" ? dark : light;
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: c.accent,
      background: c.background,
      card: c.surface,
      text: c.foreground,
      border: c.border,
      notification: c.markCoral,
    },
    fonts: {
      regular: { fontFamily: "System", fontWeight: "400" as const },
      medium: { fontFamily: "System", fontWeight: "500" as const },
      bold: { fontFamily: "System", fontWeight: "600" as const },
      heavy: { fontFamily: "System", fontWeight: "700" as const },
    },
  };
  return (
    <FleetProvider setup={setup} accounts={accounts} token={accessToken}>
      <NavigationContainer ref={nav} theme={theme} linking={linking}>
        <Alerts />
        <LightboxHost />
        <Shell>
          <Stack.Navigator screenOptions={{ headerBackButtonDisplayMode: "minimal" }}>
            <Stack.Screen name="StartThread" component={StartThreadScreen} options={mainHeader} />
            <Stack.Screen
              name="Thread"
              component={ThreadScreen}
              // The bar is the page's own color, so it reads as no bar. A new thread's page turns
              // into its thread in place, with no slide.
              options={({ route }) => ({
                ...mainHeader,
                headerStyle: { backgroundColor: c.background },
                animation: route.params?.instant ? "none" : "default",
              })}
            />
            <Stack.Screen
              name="PullRequest"
              component={PullRequestScreen}
              // Pushed on a thread it slides in; opened from Thread details it rises as a sheet of
              // its own. The Pull requests sheet opens it inside itself.
              options={(props) => {
                const routes = props.navigation.getState().routes;
                const at = routes.findIndex((r) => r.key === props.route.key);
                const inSheet = routes.slice(0, at).some((r) => r.name !== "Thread" && r.name !== "StartThread");
                return inSheet ? { ...sheet(c), ...back(props) } : {};
              }}
            />
            <Stack.Screen
              name="ThreadDetails"
              component={ThreadDetailsScreen}
              // Its header stays solid, as its screen lays out under one, on the sheet's background.
              options={{
                ...sheet(c),
                headerTransparent: false,
                headerStyle: { backgroundColor: c.background },
                title: t("Thread details"),
                sheetAllowedDetents: [0.6, 0.95],
              }}
            />
            <Stack.Screen
              name="ThreadChanges"
              component={ThreadChangesScreen}
              // A solid header, as Thread details has, since its list lays out under one.
              options={{
                ...sheet(c),
                headerTransparent: false,
                headerStyle: { backgroundColor: c.background },
                title: t("Changes"),
                sheetAllowedDetents: [0.6, 0.95],
              }}
            />
            {/* Its title is the page's own: a native header here leaves the list's foot under the screen's edge. */}
            <Stack.Screen name="NewThread" component={NewThreadScreen} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="NewOrchestrator" component={NewOrchestratorScreen} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="Search" component={SearchScreen} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="ThreadFiles" component={ThreadFilesScreen} options={{ ...sheet(c), headerShown: false }} />
            {/* The sheet's grabber is its own; each page's header is its stack's. */}
            <Stack.Screen name="Settings" component={SettingsSheet} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="OrchestratorInbox" component={OrchestratorInboxScreen} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="PullRequests" component={PullRequestsSheet} options={{ ...sheet(c), headerShown: false }} />
            <Stack.Screen name="Projects" component={ProjectsSheet} options={{ ...sheet(c), headerShown: false }} />
          </Stack.Navigator>
        </Shell>
      </NavigationContainer>
    </FleetProvider>
  );
}

/** What this phone calls itself to the computers it signs in to. */
const DEVICE_NAME = PHONE;

function Gate() {
  const { user, accessToken, proof } = useAccount();
  const [setup, setSetup] = useState<Setup>();
  // The account's computers' sessions and approvals, read once signed in.
  const [accounts, setAccounts] = useState<AccountHosts | null>();
  const signedIn = user === undefined ? undefined : !!user;
  useEffect(() => {
    if (signedIn === undefined) return;
    if (!signedIn) return setAccounts(null);
    void AccountHosts.load(accessToken, DEVICE_NAME, proof).then(setAccounts, () => setAccounts(null));
  }, [signedIn]);
  useEffect(() => void loadSetup().then(setSetup), []);
  if (user === undefined || !setup || (user && accounts === undefined)) return <Loading />;
  // Signed out, as a phone set up over Tailscale is after its update: the account comes first.
  if (!user) return <SignIn />;
  if (!setup.onboarded)
    return (
      <Onboarding
        accounts={accounts ?? undefined}
        token={accessToken}
        onDone={(next) => {
          saveSetup(next);
          setSetup(next);
        }}
      />
    );
  return <Main setup={setup} accounts={accounts ?? undefined} />;
}

export default function App() {
  // The language loads before the first frame, and the whole app remounts when it changes, so
  // every string, React's or not, is in the new one.
  const [language, setShown] = useState<string>();
  useEffect(() => {
    const show = () => setShown(i18next.language);
    void startLanguage().then(show);
    i18next.on("languageChanged", show);
    return () => i18next.off("languageChanged", show);
  }, []);
  if (!language) return null;
  return (
    <GestureHandlerRootView key={language} style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AccountProvider>
          <Gate />
          <Dialogs />
        </AccountProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  // A hairline marks the main view's edge, since on dark it and the sidebar are both black.
  shade: { borderWidth: StyleSheet.hairlineWidth, borderRadius: ROUND, borderCurve: "continuous" },
});
