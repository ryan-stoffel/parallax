// The sidebar, as T3 Code's home: a page for each tab over a glass tab bar. Threads (Sidebar.tsx) is
// the thread list. Pull requests, Projects, Usage, and Settings are the first pages of their sheets
// (App.tsx), shown here in place. What one opens rises as its sheet, so closing that returns here.
// On a phone it's a screen of its own that stays mounted, and in a wide window a column beside the main
// view. On a folded iPhone Duo the tabs, New thread, and Search are a rail under the clock instead, so
// the page has the window's full height.
import { NavigationContext, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { t } from "i18next";
import type { LucideIcon } from "lucide-react-native";
import { ChartNoAxesColumn, GitPullRequest, Info, LayoutGrid, MessageSquare, Settings } from "lucide-react-native";
import { useContext, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { msg } from "../../desktop/src/i18n";
import { Glass, GlassButton } from "./Glass";
import { SidebarControl } from "./nav";
import { ProjectList } from "./Projects";
import { PullRequestList } from "./PullRequests";
import { SettingsScreen } from "./Settings";
import { SidebarActions, ThreadList } from "./Sidebar";
import { Icon, T, useColors } from "./ui";
import { UsageScreen } from "./Usage";

type Tab = "Threads" | "PullRequests" | "Projects" | "Usage" | "Settings";

/** The tabs in order. A title is shown with `t`. */
const tabs: [Tab, string, LucideIcon][] = [
  ["Threads", msg("Threads"), MessageSquare],
  ["PullRequests", msg("Pull requests"), GitPullRequest],
  ["Projects", msg("Projects"), LayoutGrid],
  ["Usage", msg("Usage"), ChartNoAxesColumn],
  ["Settings", msg("Settings"), Settings],
];

type Sheet = "PullRequests" | "Projects" | "Settings";

/** Opens `sheet` on one of its pages alone, so going back from that closes the sheet. */
function useOpenIn() {
  const root = useNavigation<{ navigate: (sheet: Sheet, page: { screen: string; params?: object }) => void }>();
  return (sheet: Sheet, screen: string, params?: object) => root.navigate(sheet, { screen, params });
}

type PageNavigation = ComponentProps<typeof ProjectList>["navigation"];

/**
 * A sheet's first page as a tab: its title and header button at the top, as the sheet's header has
 * them, then the page. The page navigates as it does in its sheet: it opens its pages there, and its
 * `headerRight` shows here.
 */
function TabPage({
  title,
  sheet,
  action,
  children,
}: {
  title: string;
  sheet: Sheet;
  /** A header button of the sheet's own, not its page's. */
  action?: ReactNode;
  children: (navigation: PageNavigation) => ReactNode;
}) {
  const root = useNavigation();
  const openIn = useOpenIn();
  const insets = useSafeAreaInsets();
  const { shown, rail } = useContext(SidebarControl);
  const [right, setRight] = useState<() => ReactNode>();
  const navigation = useMemo(
    () =>
      ({
        ...root,
        navigate: (screen: string, params?: object) => openIn(sheet, screen, params),
        setOptions: ({ headerRight }: { headerRight?: () => ReactNode }) => setRight(() => headerRight),
        // Off screen, it needn't keep itself fresh.
        isFocused: () => shown,
      }) as unknown as PageNavigation,
    [root, sheet, shown],
  );
  return (
    <NavigationContext value={navigation as never}>
      <View style={[styles.top, { marginTop: insets.top }]}>
        <T accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </T>
        {action ?? right?.()}
      </View>
      {/* A tab bar under the page, not the page, keeps clear of the home indicator. */}
      <SafeAreaInsetsContext value={{ ...insets, top: 0, bottom: rail ? insets.bottom : 0, right: 0 }}>
        <View style={{ flex: 1 }}>{children(navigation)}</View>
      </SafeAreaInsetsContext>
    </NavigationContext>
  );
}

export function Sidebar() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const openIn = useOpenIn();
  const { wide, rail } = useContext(SidebarControl);
  const [tab, setTab] = useState<Tab>("Threads");
  const bottom = Math.max(insets.bottom - 6, 12);
  const bar = (
    <Glass style={rail ? styles.barDown : styles.bar}>
      <View accessibilityRole="tablist" style={[styles.tabs, rail && { flexDirection: "column" }]}>
        {tabs.map(([key, title, icon]) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={t(title)}
            accessibilityState={{ selected: tab === key }}
            onPress={() => {
              if (tab === key) return;
              void Haptics.selectionAsync();
              setTab(key);
            }}
            style={({ pressed }) => [styles.tab, tab === key && { backgroundColor: c.selected }, pressed && { opacity: 0.6 }]}
          >
            <Icon icon={icon} size={22} color={tab === key ? c.accent : c.foreground} />
          </Pressable>
        ))}
      </View>
    </Glass>
  );
  return (
    <View
      style={{
        flex: 1,
        flexDirection: rail ? "row" : "column",
        paddingRight: wide || rail ? 0 : insets.right,
        backgroundColor: c.background,
      }}
    >
      <View style={{ flex: 1 }}>
        {/* The threads stay mounted, so their place, filters, and drawers keep. */}
        <View style={{ flex: 1, display: tab === "Threads" ? "flex" : "none", paddingBottom: rail ? bottom : 0 }}>
          <ThreadList />
        </View>
        {tab === "PullRequests" && (
          <TabPage title={t("Pull requests")} sheet="PullRequests">
            {() => <PullRequestList />}
          </TabPage>
        )}
        {tab === "Projects" && (
          <TabPage title={t("Projects")} sheet="Projects">
            {(navigation) => <ProjectList navigation={navigation} route={{ key: "Projects", name: "ProjectList" }} />}
          </TabPage>
        )}
        {tab === "Usage" && (
          <TabPage title={t("Usage")} sheet="Settings">
            {() => <UsageScreen />}
          </TabPage>
        )}
        {tab === "Settings" && (
          <TabPage
            title={t("Settings")}
            sheet="Settings"
            action={
              <GlassButton label={t("About Parallax")} onPress={() => openIn("Settings", "About")}>
                <Icon icon={Info} size={20} />
              </GlassButton>
            }
          >
            {() => <SettingsScreen />}
          </TabPage>
        )}
      </View>
      {rail ? (
        <View style={[styles.rail, { width: insets.right, paddingBottom: bottom }]}>
          <SidebarActions />
          <View style={{ flex: 1 }} />
          {bar}
        </View>
      ) : (
        <View style={[styles.foot, { paddingBottom: bottom }]}>{bar}</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { height: 60, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingLeft: 20, paddingRight: 16 },
  title: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: "600" },
  foot: { paddingHorizontal: 16, paddingTop: 6 },
  // Under the clock, which no inset gives the height of, and centered on it.
  rail: { paddingTop: 168, paddingRight: 10, alignItems: "center", gap: 12 },
  barDown: { width: 60, height: 290, flexShrink: 1, borderRadius: 30 },
  bar: { height: 60, borderRadius: 30 },
  tabs: { flex: 1, flexDirection: "row", padding: 5 },
  tab: { flex: 1, borderRadius: 25, alignItems: "center", justifyContent: "center" },
});
