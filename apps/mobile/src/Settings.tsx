// Settings, a sheet from the sidebar's profile picture, laid out as the desktop's: the account's
// row, which opens Account (AccountScreen.tsx), then the desktop's sections with its plain icons,
// each a page pushed inside the sheet. General and Appearance are this phone's own: its
// notifications, by kind with a test, its dictation, and its theme. The others are a computer's, with a picker
// for another (SettingsComputer.tsx), and Connections also has this phone's computers. About,
// from the sheet's info button, has the version and links. What the desktop's Settings keeps on
// the desktop itself, such as its browser, keybinds, window, fonts, editors, terminal, and
// updates, stays there.
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  Bot,
  Activity,
  Bug,
  Copy,
  CalendarClock,
  ChartNoAxesColumn,
  ChevronRight,
  CircleCheck,
  GitBranch,
  HardDrive,
  Info,
  KeyRound,
  LifeBuoy,
  MessageSquare,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  Plus,
  RefreshCw,
  Server,
  Settings as SettingsIcon,
  ShieldCheck,
  SquareTerminal,
  Star,
  Sun,
  Trash2,
  type LucideIcon,
} from "lucide-react-native";
import { getLocales } from "expo-localization";
import { t } from "i18next";
import { useEffect, useState } from "react";
import { AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { appVersion } from "../modules/pinned-tls";
import { Avatar, finishStep, nameOf, useAccount } from "./Account";
import { formatCode } from "./accountPrompts";
import { restarting, useRestarting } from "./computerUpdate";
import { ComputerVersion } from "./ComputerVersion";
import { showAlert } from "./dialogStore";
import { useComputer, useFleet, type Computer } from "./fleet";
import * as Clipboard from "expo-clipboard";
import { connectionLogText } from "./connectionLog";
import { chooseLanguage } from "./language";
import { useNav, type PhonePage, type SettingsScreens } from "./nav";
import { pairedId } from "./machines";
import { AddInstructions } from "./Onboarding";
import { Pairing } from "./PairScreen";
import { isLanguage, languages, matchLanguage, msg } from "../../desktop/src/i18n";
import { accessLevels } from "../../desktop/src/renderer/catalog";
import { allAccess } from "./offers";
import { setPrefs, usePrefs, type Prefs } from "./prefs";
import { askForNotifications, notificationsOn, notify, registerWithRelay } from "./push";
import { isRelay, ordered } from "./routes";
import { pages, versionLine, type SettingsPage } from "./settingsLogic";
import { Action, can, Page, Section, SelectRow, SwitchRow } from "./SettingsParts";
import { DeviceIcon, Dot, GitHubLogo, Icon, Mark, Row, T, useColors } from "./ui";

const REPO = "https://github.com/ryan-stoffel/parallax";
/** Parallax's public pages (`site/`): the privacy policy both stores want linked in the app, and support. */
const PRIVACY = "https://parallax.codes/privacy";
const SUPPORT = "https://parallax.codes/support";

function status(m: Computer): string {
  if (m.gate?.kind === "setup") return t("New computer · Needs setup");
  if (m.gate?.kind === "waiting") return t("Waiting for approval · {{code}}", { code: formatCode(m.gate.code) });
  if (m.gate?.kind === "refused") return sentence(m.gate.message);
  if (m.state.updating || restarting(m.machine.id, m.connectedNow)) return t("Updating…");
  if (m.state.status === "connected") return t("Connected · Parallax {{version}}", { version: m.state.plxd });
  if (m.state.status === "failed") return m.state.error.message;
  return t("Connecting…");
}

/** plxd's reason, such as "this device was removed", as a sentence. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;

/** An account computer's routes, best first, as 0091 tries them. */
const routesOf = ({ machine: { account } }: Computer) =>
  account ? ordered(account.hostId, account).map((r) => (isRelay(r) ? "Parallax Connect" : r)).join(" · ") : "";

function StatusDot({ m }: { m: Computer }) {
  const c = useColors();
  return <Dot color={m.shownConnected ? c.added : m.state.status === "connecting" && !m.gate ? c.warning : c.faintForeground} />;
}

const versionName = () => versionLine(appVersion());

/** A small pill of a color, such as a computer's Default. */
function Pill({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.pill, { backgroundColor: `${color}24` }]}>
      <T style={{ fontSize: 12, lineHeight: 16, fontWeight: "600", color }}>{label}</T>
    </View>
  );
}

/** The signed-in user's row at the top: their picture, name, and email, opening Account. */
function ProfileRow() {
  const c = useColors();
  const nav = useNav();
  const { user } = useAccount();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Your Parallax account")}
      onPress={() => nav.navigate("Account")}
      style={({ pressed }) => [
        styles.profile,
        { backgroundColor: pressed ? c.selected : c.surface, borderColor: c.border },
      ]}
    >
      <Avatar size={52} />
      <View style={{ flex: 1, gap: 2 }}>
        <T numberOfLines={1} style={{ fontSize: 17, lineHeight: 22, fontWeight: "600" }}>
          {nameOf(user) ?? t("Parallax account")}
        </T>
        <T muted numberOfLines={1} style={{ fontSize: 14, lineHeight: 19 }}>
          {user?.email ?? t("Your account, name, and picture")}
        </T>
      </View>
      <Icon icon={ChevronRight} size={16} color={c.faintForeground} />
    </Pressable>
  );
}

/** This phone's own settings pages' titles. Shown with `t`. */
export const phonePages: Record<PhonePage, string> = { general: msg("General"), appearance: msg("Appearance") };

/**
 * Settings' sections, in the desktop's order with its icons, but its Browser and Keybinds, which
 * are the desktop's own. Accounts and API keys are part of Providers, as on the desktop.
 */
const sections: [PhonePage | SettingsPage | "usage", LucideIcon][] = [
  ["general", SettingsIcon],
  ["threads", MessageSquare],
  ["appearance", Palette],
  ["providers", Bot],
  ["usage", ChartNoAxesColumn],
  ["schedules", CalendarClock],
  ["sourceControl", GitBranch],
  ["computerUse", MousePointerClick],
  ["scripts", SquareTerminal],
  ["connections", Server],
  ["storage", HardDrive],
];

/** Settings' first page: the account, then each section, which pushes its page inside the sheet. */
export function SettingsScreen() {
  const c = useColors();
  const nav = useNav();
  const { computers, defaultId } = useFleet();
  // A computer's sections open on the default computer, or the first.
  const id = defaultId ?? computers[0]?.machine.id ?? "";
  const open = (key: (typeof sections)[number][0]) => {
    if (key === "usage") nav.navigate("Usage");
    else if (key === "general" || key === "appearance") nav.navigate("PhoneSettings", { page: key });
    else nav.navigate("ComputerSettings", { id, page: key });
  };
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 24, paddingBottom: 40 }}
    >
      <ProfileRow />
      <Section>
        {sections.map(([key, icon], i) => (
          <Row
            key={key}
            icon={icon}
            title={t(key === "usage" ? "Usage" : key === "general" || key === "appearance" ? phonePages[key] : pages[key])}
            chevron
            last={i === sections.length - 1}
            onPress={() => open(key)}
          />
        ))}
      </Section>
      <T faint style={styles.version}>
        {versionName()}
      </T>
    </ScrollView>
  );
}

/** General: this phone's notifications, by kind, with a test. */
function GeneralPage() {
  const prefs = usePrefs();
  const { accessToken } = useAccount();
  const [on, setOn] = useState<boolean>();
  const [relay, setRelay] = useState<string>();

  const check = () => void notificationsOn().then(setOn);
  useEffect(() => {
    check();
    void registerWithRelay(accessToken).then(setRelay);
    const sub = AppState.addEventListener("change", (s) => s === "active" && check());
    return () => sub.remove();
  }, []);

  const kind = (key: keyof Prefs["notify"], title: string, detail: string) => (
    <SwitchRow
      title={title}
      detail={detail}
      value={prefs.notify[key]}
      disabled={!on}
      onChange={(v) => setPrefs({ notify: { ...prefs.notify, [key]: v } })}
    />
  );

  return (
    <Section
      title={t("Notifications")}
      footer={
        on
          ? t(
              "When a thread needs your approval, or stays finished or failed for 30 seconds, while Parallax is open or for about 30 seconds after you leave it. {{relay}}",
              { relay: relay ?? t("It also notifies while closed.") },
            )
          : undefined
      }
    >
      {!on ? (
        <Row
          title={t("Turn on notifications")}
          detail={t("Hear when a thread needs you, finishes, or fails.")}
          chevron
          last
          onPress={() => void askForNotifications().then((ok) => (ok ? check() : Linking.openSettings()))}
        />
      ) : (
        <>
          {kind("needsYou", t("Needs you"), t("A thread asks for your approval or an answer."))}
          {kind("done", t("Finished"), t("A thread finishes and stays finished for 30 seconds."))}
          {kind("failed", t("Failed"), t("A thread stops on an error and stays stopped for 30 seconds."))}
          <Row
            title={t("Test notification")}
            detail={t("Sends one, as a thread that finished would.")}
            last
            right={
              <Action
                label={t("Send")}
                onPress={() => {
                  notify("done", "", "test", "Parallax");
                  showAlert(t("Sent"), t("Leave the app within a few seconds to see it as a banner."));
                }}
              />
            }
          />
        </>
      )}
    </Section>
  );
}

/** Dictation: whether what's dictated is tidied up, and where its audio goes. */
function DictationSection() {
  const { cleanDictation } = usePrefs();
  return (
    <Section
      title={t("Dictation")}
      footer={
        Platform.OS === "ios"
          ? t("iOS turns your voice into text, on this iPhone where it can for your language and otherwise through Apple.")
          : t("Android turns your voice into text, on this phone where it can for your language and otherwise through its speech service.")
      }
    >
      <SwitchRow
        title={t("Clean up dictation")}
        detail={t(
          "A small model from a computer's providers removes filler words, fixes punctuation, and restores code names. It receives the text and the names of files you mention, never your audio. Off, dictation goes in as transcribed.",
        )}
        value={cleanDictation}
        onChange={(v) => setPrefs({ cleanDictation: v })}
        last
      />
    </Section>
  );
}

/** Language: the phone's, or one picked here, which the whole app switches to at once (0105). */
function LanguageSection() {
  const prefs = usePrefs();
  const system = languages.find((l) => l.code === matchLanguage(getLocales().map((locale) => locale.languageTag)));
  return (
    <Section title={t("Language")}>
      <SelectRow
        title={t("Language")}
        detail={t("The language Parallax shows its menus and text in.")}
        value={prefs.language ?? "system"}
        options={[
          { value: "system", label: t("System"), right: system?.name },
          ...languages.map((l) => ({ value: l.code, label: l.name })),
        ]}
        onChange={(value) => void chooseLanguage(isLanguage(value) ? value : undefined)}
        last
      />
    </Section>
  );
}

/** Appearance: which theme this phone shows. */
function AppearancePage() {
  const prefs = usePrefs();
  return (
    <Section title={t("Theme")}>
      <SelectRow
        title={t("Color scheme")}
        detail={t("Which theme shows. System follows your phone.")}
        value={prefs.appearance}
        options={[
          { value: "system", label: t("System"), icon: Monitor },
          { value: "light", label: t("Light"), icon: Sun },
          { value: "dark", label: t("Dark"), icon: Moon },
        ]}
        onChange={(appearance) => setPrefs({ appearance })}
        last
      />
    </Section>
  );
}

/** One of this phone's own settings pages. */
export function PhoneSettingsScreen({ route }: NativeStackScreenProps<SettingsScreens, "PhoneSettings">) {
  return (
    <Page>
      {route.params.page === "general" ? (
        <>
          <LanguageSection />
          <GeneralPage />
          <DictationSection />
        </>
      ) : (
        <AppearancePage />
      )}
    </Page>
  );
}

/** Threads' settings of this phone's own: the computer new threads start on, and their access. */
export function NewThreadsSection() {
  const { computers, defaultId, setDefault } = useFleet();
  const { access } = usePrefs();
  return (
    <Section title={t("New threads")}>
      <SelectRow
        title={t("Computer")}
        detail={t("The computer a new thread starts on, while it's connected. New thread's picker can choose another.")}
        value={defaultId ?? ""}
        options={computers.map((m) => ({ value: m.machine.id, label: m.machine.name }))}
        onChange={setDefault}
      />
      <SelectRow
        title={t("Access")}
        detail={t("What a new thread may do without asking. The prompt box's Access can change it for one thread.")}
        value={access ?? "default"}
        options={[
          { value: "default", label: t("Provider's default") },
          ...allAccess.map((level) => ({
            value: level,
            label: t(accessLevels[level].label),
            description: t(accessLevels[level].description),
          })),
        ]}
        onChange={(value) => setPrefs({ access: value === "default" ? undefined : value })}
        last
      />
    </Section>
  );
}

/**
 * Connections' settings of this phone's own: its computers, each with its page, the account's
 * computers removed from this phone, and Add computer. A phone whose key was removed or made
 * read-only also starts over with a new key here (0091). Opening it lists the account's computers
 * again.
 */
export function PhoneConnections() {
  const c = useColors();
  const nav = useNav();
  const { computers, defaultId, discover, removed, restore, keyStanding, asksAfterStartOver, startOver, finishSignIn } = useFleet();
  useEffect(discover, []);
  const confirmStartOver = () =>
    showAlert(
      t("Start over with a new key?"),
      asksAfterStartOver
        ? t(
            "This deletes this phone's key and its sessions on your account's computers, and that key can't return. Nothing connects until you allow this phone on another device, or with plx connect approve on one of your computers. It shows there as a new device, and allowing it gives full access.",
          )
        : t(
            "This deletes this phone's key and its sessions on your account's computers, and that key can't return. Nothing connects until you set up one of them here with its code, from Show setup code in its Settings or from plx connect. That gives this phone full access.",
          ),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Start over"),
          style: "destructive",
          onPress: () =>
            void startOver().then((failed) => failed && showAlert(t("Couldn't start over"), failed)),
        },
      ],
    );
  return (
    <>
      {keyStanding && (
        <Section
          title={keyStanding === "removed" ? t("This phone was removed") : t("This phone is read-only")}
          footer={
            keyStanding === "removed"
              ? t("Your computers refuse its key for good. To use them from here again, start over with a new key.")
              : t("It reads threads and can't change anything, and its key stays that way. For full access, start over with a new key.")
          }
        >
          <Row icon={KeyRound} iconColor={c.accent} title={t("Start over with a new key")} last onPress={confirmStartOver} />
        </Section>
      )}
      {finishSignIn && !keyStanding && (
        <Section footer={finishStep()}>
          <Row
            icon={KeyRound}
            iconColor={c.accent}
            title={t("Finish signing in")}
            last
            onPress={() =>
              void finishSignIn().then((failed) => failed && showAlert(t("Couldn't finish signing in"), failed))
            }
          />
        </Section>
      )}
      <Section
        title={t("Computers")}
        footer={t("New threads start on the default computer. The computers you set up with plx connect join on their own.")}
      >
        {computers.map((m) => (
          <Row
            key={m.machine.id}
            leading={<DeviceIcon name={m.machine.name} size={18} color={c.mutedForeground} />}
            title={m.machine.name}
            detail={status(m)}
            chevron
            onPress={() => nav.navigate("Computer", { id: m.machine.id })}
            right={
              <View style={styles.line}>
                {m.machine.id === defaultId && <Pill label={t("Default")} color={c.accent} />}
                <StatusDot m={m} />
              </View>
            }
          />
        ))}
        {removed.map((l) => (
          <Row
            key={l.hostId}
            leading={<DeviceIcon name={l.name} size={18} color={c.faintForeground} />}
            title={l.name}
            detail={t("Removed from this phone · Tap to add")}
            onPress={() => restore(l.hostId)}
          />
        ))}
        <Row icon={Plus} iconColor={c.accent} title={t("Add computer")} last onPress={() => nav.navigate("AddComputer")} />
      </Section>
    </>
  );
}

/** This phone's connection events (connectionLog.ts), newest first, to read or copy. */
export function ConnectionLogScreen() {
  const c = useColors();
  const text = connectionLogText();
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 40 }}
    >
      <Section>
        <Row icon={Copy} title={t("Copy log")} last onPress={() => void Clipboard.setStringAsync(text)} />
      </Section>
      <T mono muted selectable style={{ fontSize: 12 }}>
        {text.split("\n").reverse().join("\n") || t("No connection events yet.")}
      </T>
    </ScrollView>
  );
}

/** About, from the Settings sheet's info button: the version, Parallax on GitHub, and its privacy policy and support page. */
export function AboutScreen() {
  const c = useColors();
  const nav = useNav();
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 40 }}
    >
      <View style={{ alignItems: "center", gap: 10, paddingTop: 12 }}>
        <Mark size={64} />
        <T style={{ fontSize: 22, fontWeight: "600" }}>Parallax</T>
        <T muted style={{ textAlign: "center" }}>
          {t("Every thread on every one of your computers, from your phone.")}
        </T>
      </View>
      <Section>
        <Row icon={Info} title={t("Version")} detail={versionName()} />
        <Row icon={Activity} title={t("Connection log")} chevron last onPress={() => nav.navigate("ConnectionLog")} />
      </Section>
      <Section>
        <Row
          leading={<GitHubLogo size={18} color={c.mutedForeground} />}
          title={t("Parallax on GitHub")}
          detail={t("The source, releases, and roadmap.")}
          chevron
          onPress={() => void Linking.openURL(REPO)}
        />
        <Row icon={Bug} title={t("Report a problem")} chevron last onPress={() => void Linking.openURL(`${REPO}/issues/new`)} />
      </Section>
      <Section>
        <Row icon={ShieldCheck} title={t("Privacy policy")} chevron onPress={() => void Linking.openURL(PRIVACY)} />
        <Row icon={LifeBuoy} title={t("Support")} chevron last onPress={() => void Linking.openURL(SUPPORT)} />
      </Section>
    </ScrollView>
  );
}

/** Each of a computer's settings pages' icon, as the desktop's Settings has it. Accounts is part of Providers. */
const pageIcons: Partial<Record<SettingsPage, LucideIcon>> = {
  providers: Bot,
  threads: MessageSquare,
  schedules: CalendarClock,
  sourceControl: GitBranch,
  computerUse: MousePointerClick,
  scripts: SquareTerminal,
  connections: Server,
  storage: HardDrive,
};

/**
 * One computer: its status, Set up for a new account computer, version, address or routes, its
 * settings pages, and Make default, Reconnect, and Remove.
 */
export function ComputerScreen({ route, navigation }: NativeStackScreenProps<SettingsScreens, "Computer">) {
  const c = useColors();
  const m = useComputer(route.params.id);
  const restartingNow = useRestarting(route.params.id, !!m?.connectedNow);
  const updating = restartingNow || !!m?.state.updating;
  const { defaultId, setDefault, remove, setUp } = useFleet();
  useEffect(() => navigation.setOptions({ title: m?.machine.name ?? t("Computer") }), [m?.machine.name]);
  if (!m) return null;
  const isDefault = m.machine.id === defaultId;
  const shown = (Object.keys(pageIcons) as SettingsPage[]).filter((page) => page !== "computerUse" || can(m, "computerUse"));
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 40 }}
    >
      <View style={{ alignItems: "center", gap: 8, paddingTop: 12 }}>
        <DeviceIcon name={m.machine.name} size={44} color={c.mutedForeground} />
        <T style={{ fontSize: 20, fontWeight: "600" }}>{m.machine.name}</T>
        <View style={styles.line}>
          <StatusDot m={m} />
          <T muted>{updating ? t("Updating…") : m.shownConnected ? t("Connected") : m.gate ? status(m) : m.state.status === "connecting" ? t("Connecting…") : t("Not reachable")}</T>
          {isDefault && <Pill label={t("Default")} color={c.accent} />}
        </View>
      </View>
      {m.cap && (
        <Section footer={m.cap.body}>
          <Row title={m.cap.title} last />
        </Section>
      )}
      {m.gate && (
        <Section footer={t("Type the code from Show setup code in its Settings > Connections, or from plx connect, or approve this phone from a device that already uses it.")}>
          <Row icon={KeyRound} iconColor={c.accent} title={m.gate.kind === "refused" ? t("Try again") : t("Set up")} last onPress={() => setUp(m.machine.id)} />
        </Section>
      )}
      <Section>
        <ComputerVersion m={m} />
        {m.state.status === "failed" && !updating && <Row title={t("Last error")} detail={m.state.error.message} />}
        {m.machine.account ? (
          <Row
            title={t("Routes")}
            detail={routesOf(m)}
            chevron
            last
            onPress={() => navigation.navigate("ComputerRoutes", { id: m.machine.id })}
          />
        ) : (
          <Row title={t("Paired on this Wi‑Fi")} detail={m.machine.paired?.routes[0] ?? ""} last />
        )}
      </Section>
      {m.shownConnected && (
        <Section title={t("Settings")} footer={t("Saved on {{computer}}, for every device that reaches it.", { computer: m.machine.name })}>
          {shown.map((page, i) => (
            <Row
              key={page}
              icon={pageIcons[page]}
              title={t(pages[page])}
              chevron
              last={i === shown.length - 1}
              onPress={() => navigation.navigate("ComputerSettings", { id: m.machine.id, page })}
            />
          ))}
        </Section>
      )}
      <Section footer={t("New threads start on the default computer.")}>
        <Row
          icon={Star}
          title={isDefault ? t("Default computer") : t("Make default")}
          onPress={isDefault ? undefined : () => setDefault(m.machine.id)}
          right={isDefault ? <CircleCheck size={20} color={c.accent} /> : undefined}
        />
        <Row icon={RefreshCw} title={t("Reconnect")} onPress={() => void window.parallax.retry(m.machine.id)} />
        <Row
          icon={Trash2}
          title={t("Remove from this phone")}
          destructive
          last
          onPress={() =>
            showAlert(t("Remove {{computer}}?", { computer: m.machine.name }), t("Its threads leave this phone. Add it again any time."), [
              { text: t("Cancel"), style: "cancel" },
              {
                text: t("Remove"),
                style: "destructive",
                onPress: () => {
                  remove(m.machine.id);
                  navigation.goBack();
                },
              },
            ])
          }
        />
      </Section>
      <T faint selectable style={styles.version}>
        {m.machine.id}
      </T>
    </ScrollView>
  );
}

/**
 * Add computer: the command that adds one to the account, after which it joins the list on its
 * own, or pairing one on this Wi‑Fi that isn't on the account.
 */
export function AddComputerScreen({ navigation }: NativeStackScreenProps<SettingsScreens, "AddComputer">) {
  const c = useColors();
  const { add, deviceKey, discover } = useFleet();
  const [pairing, setPairing] = useState(false);
  // Back from the computer that ran it, the account lists it.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && discover());
    return () => sub.remove();
  }, []);
  if (pairing)
    return (
      <Pairing
        onPaired={(saved) => {
          add({ id: pairedId(saved), name: saved.name, paired: saved });
          navigation.goBack();
        }}
        onCancel={() => setPairing(false)}
      />
    );
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
    >
      <AddInstructions device={deviceKey} />
      <Pressable accessibilityRole="button" onPress={() => setPairing(true)} style={{ alignSelf: "center", padding: 10 }}>
        <T style={{ fontSize: 14, color: c.accent }}>{t("Pair a computer on this Wi‑Fi instead")}</T>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  profile: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  version: { fontSize: 12, textAlign: "center" },
});
