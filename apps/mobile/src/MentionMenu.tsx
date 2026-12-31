// The message box's `@` menu, as the desktop composer's: the account's other computers, models,
// threads, and files that match what's typed, in the desktop's order and by its matching
// (mentionMenu.ts, modelMentions.ts).
import { t } from "i18next";
import { FileText } from "lucide-react-native";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { agentWorkOn, readAgentWork } from "../../desktop/src/renderer/agentWork";
import { lastPrompt } from "../../desktop/src/renderer/attention";
import {
  matchPaths,
  maxMentions,
  maxThreadRows,
  rankThreads,
  typedTrigger,
} from "../../desktop/src/renderer/mentionMenu";
import { accountFor, modelsFor, nameModel, typingModel } from "../../desktop/src/renderer/modelMentions";
import { isRemoteControl } from "../../desktop/src/renderer/remoteControl";
import type { ThreadsState } from "../../desktop/src/renderer/threads";
import { useFleet, type Computer } from "./fleet";
import { ProviderLogo } from "./logos";
import { draftLink, mentionsIn, tokenMention, type Mention, type Takes } from "./mentions";
import { ago } from "./nav";
import { mentionCatalog, type Offer } from "./offers";
import { RepoIcon, useSharedIcons } from "./RepoIcon";
import { byName } from "./slash";
import { DeviceIcon, Icon, T, useColors } from "./ui";

/** A row of the menu, and the Markdown a pick puts in place of the `@`. */
interface Entry {
  key: string;
  group: string;
  icon: ReactNode;
  label: string;
  /** Muted after the label: a file's folder, or why a computer can't be named. */
  note?: string;
  /** Whose it is, at the row's end: an account, a repository, or a computer. */
  where?: { icon?: ReactNode; name: string };
  age?: string;
  disabled?: boolean;
  /** Why a pick is refused, for people, once the message names as many as it can. */
  over?: string;
  markdown: string;
}

/** The menu at the cursor: what the `@` covers, its rows, and the one Return picks, if any. */
export interface MentionMenu {
  from: number;
  to: number;
  entries: Entry[];
  loading: boolean;
  first?: Entry;
}

/** Thread `runId`'s title in `state`, or undefined for one it doesn't list. */
export const titleIn = (state: ThreadsState | undefined, runId: string) => {
  const thread = state?.threads.find((each) => each.id === runId);
  return thread && (state?.titles[runId] ?? thread.title ?? t("Untitled"));
};

/** The account's computers other than `computer`, by relay id, which a message can name (0101). */
export function useOthers(computer: Computer | undefined) {
  const { computers } = useFleet();
  return useMemo(
    () =>
      computers.flatMap((other) =>
        other.machine.account && other.machine.id !== computer?.machine.id
          ? [{ relayId: other.machine.account.hostId, other }]
          : [],
      ),
    [computers, computer?.machine.id],
  );
}

/** What `computer` takes in a message, and the `@` menu for `plain`, the box's text, at `cursor`. */
export function useMentions({
  computer,
  runId,
  repo,
  offers,
  draft,
  plain,
  cursor,
}: {
  computer: Computer | undefined;
  /** The open thread, which can't name itself. */
  runId?: string;
  /** A new thread's repository, whose files are listed. */
  repo?: string;
  offers: Offer[];
  draft: string;
  plain: string;
  /** Undefined while text is selected. */
  cursor?: number;
}): { takes: Takes; menu?: MentionMenu } {
  const c = useColors();
  const shared = useSharedIcons();
  const others = useOthers(computer);
  const hostId = computer?.machine.id;
  const state = computer?.view.state;
  const capabilities = computer?.view.capabilities ?? {};
  // Offline, plxd's capabilities are gone, so what the message already names is kept.
  const offline = Object.keys(capabilities).length === 0;
  const max = capabilities["threadContext"]?.["maxThreads"];
  const maxThreads = typeof max === "number" ? max : 0;
  const catalog = useMemo(() => mentionCatalog(hostId ?? "", offers), [hostId, offers]);
  // Not in a Remote Control session, which has none of Parallax's tools to run a model with (0110).
  const remoteControl = isRemoteControl(runId ? state?.runs[runId] : undefined);
  const namesModels = maxThreads > 0 && "modelMentions" in capabilities && !remoteControl;
  const takes: Takes = {
    title: (id) => (id === runId ? undefined : titleIn(state, id)),
    maxThreads: offline ? Infinity : maxThreads,
    lists: (id) => (offline || "agentWork" in capabilities) && others.some((o) => o.relayId === id),
    catalog: offline ? { hostId: "", instances: [], models: [], known: [] } : namesModels ? catalog : undefined,
  };

  const typed =
    cursor === undefined
      ? undefined
      : typedTrigger(plain.slice(0, cursor), (query) => namesModels && typingModel(catalog, query));
  const at = typed?.kind === "@" ? { query: typed.query, from: cursor! - typed.query.length - 1 } : undefined;

  // Each new `@` lists the files again, so ones the agent made show up. The last list shows meanwhile.
  const pathsKey = hostId && (runId || repo) ? `${hostId}/${runId ?? repo}` : undefined;
  const [paths, setPaths] = useState<{ key: string; list: string[] }>();
  useEffect(() => {
    if (at === undefined || !hostId || !pathsKey) return;
    let live = true;
    void window.parallax
      .request(hostId, "repo/files", { repo, runId })
      .then((r) => live && setPaths({ key: pathsKey, list: "result" in r ? r.result.files : [] }));
    return () => {
      live = false;
    };
  }, [at?.from, pathsKey]);
  const loadedPaths = paths && paths.key === pathsKey ? paths.list : undefined;

  // The threads `thread/search` found by their messages for what's typed, and for what.
  const [searched, setSearched] = useState<{ query: string; ids: string[] }>();
  const search = maxThreads > 0 ? at?.query.trim() : undefined;
  useEffect(() => {
    if (!hostId || !search) return;
    let live = true;
    void window.parallax
      .request(hostId, "thread/search", { query: search })
      .then(
        (r) => live && setSearched({ query: search, ids: "result" in r ? r.result.threads.map((each) => each.id) : [] }),
      );
    return () => {
      live = false;
    };
  }, [hostId, search]);

  // Each new `@` asks the other computers whether they take agent work, as the desktop does.
  const listed =
    maxThreads > 0 && "agentWork" in capabilities
      ? others
          .filter(({ other }) => other.connectedNow)
          .map((o) => ({ ...o, capable: "agentWork" in o.other.view.capabilities }))
      : [];
  const asked = listed
    .filter((o) => o.capable)
    .map((o) => o.other.machine.id)
    .join("\n");
  const workOn = agentWorkOn.use();
  useEffect(() => {
    if (at === undefined || !asked) return;
    for (const id of asked.split("\n")) void readAgentWork(id);
  }, [at?.from, asked]);

  if (!at) return { takes };
  const named = mentionsIn(draft);
  const count = (kind: Mention["at"]) => named.filter((m) => m.at === kind).length;
  const names = (is: (m: Mention) => boolean) => named.some(is);
  const tooManyThreads = (most: number) => t("A message names at most {{max}} threads.", { max: most });
  const gray = c.mutedForeground;

  const computers = byName(listed, at.query, (o) => o.other.machine.name)
    .filter((o) => !names((m) => m.at === "computer" && m.computer === o.relayId))
    .map(({ relayId, other: { machine }, capable }): Entry => {
      const on = workOn[machine.id];
      const why = !capable
        ? t("Needs a newer plxd")
        : on === undefined
          ? t("Checking…")
          : on
            ? undefined
            : t("Agents can't work here");
      return {
        key: `computer:${relayId}`,
        group: t("Computers"),
        icon: <DeviceIcon name={machine.name} size={17} color={gray} />,
        label: machine.name,
        note: why,
        disabled: !!why,
        over:
          count("computer") >= maxMentions
            ? t("A message names at most {{max}} computers.", { max: maxMentions })
            : undefined,
        markdown: draftLink({ at: "computer", computer: relayId, name: machine.name }),
      };
    });

  const models = (namesModels ? modelsFor(catalog, at.query) : []).map((m): Entry => {
    const account = accountFor(catalog, m);
    const others = named.flatMap((each) => (each.at === "model" ? [each] : []));
    return {
      key: `model:${m.provider}/${m.id}`,
      group: t("Models"),
      icon: <ProviderLogo kind={offers.find((o) => o.id === m.provider)?.kind} size={17} />,
      label: m.name,
      where: account ? { name: account } : undefined,
      over:
        others.length >= maxMentions ? t("A message names at most {{max}} models.", { max: maxMentions }) : undefined,
      markdown: draftLink({ at: "model", ...nameModel(catalog, m, others) }),
    };
  });

  /** A thread's row, from its own computer's `from`. */
  const threadRow = (
    from: ThreadsState,
    id: string,
    where: Entry["where"],
    over: string | undefined,
    as: (name: string) => Mention,
  ): Entry => {
    const label = titleIn(from, id) ?? t("Untitled");
    const thread = from.threads.find((each) => each.id === id);
    return {
      key: `thread:${id}`,
      group: t("Threads"),
      icon: <ProviderLogo kind={from.runs[id]?.backend} size={17} />,
      label,
      where,
      age: thread && ago(lastPrompt(thread)),
      over,
      markdown: draftLink(as(label)),
    };
  };
  const threads =
    state && maxThreads > 0
      ? rankThreads(state, at.query, searched && searched.query === search ? searched.ids : [])
          .filter((id) => id !== runId && !names((m) => m.at === "thread" && m.runId === id))
          .slice(0, maxThreadRows)
          .map((id) => {
            const of = state.repos.find((r) => r.id === state.threads.find((each) => each.id === id)?.repo);
            return threadRow(
              state,
              id,
              of && !of.scratch ? { icon: <RepoIcon repo={of} shared={shared} size={14} />, name: of.name } : undefined,
              count("thread") >= maxThreads ? tooManyThreads(maxThreads) : undefined,
              (name) => ({ at: "thread", runId: id, name }),
            );
          })
      : [];
  // Only what the phone already holds of them, so typing asks no computer anything.
  const remote = listed
    .filter((o) => o.capable && workOn[o.other.machine.id])
    .flatMap((o) =>
      rankThreads(o.other.view.state, at.query, [])
        .filter((id) => !names((m) => m.at === "remote" && m.runId === id))
        .map((id) => ({ o, id, thread: o.other.view.state.threads.find((each) => each.id === id)! })),
    )
    .sort((a, b) => Date.parse(lastPrompt(b.thread)) - Date.parse(lastPrompt(a.thread)))
    .slice(0, maxThreadRows)
    .map(({ o, id }) =>
      threadRow(
        o.other.view.state,
        id,
        { icon: <DeviceIcon name={o.other.machine.name} size={14} color={c.faintForeground} />, name: o.other.machine.name },
        count("remote") >= maxMentions ? tooManyThreads(maxMentions) : undefined,
        (name) => ({ at: "remote", computer: o.relayId, runId: id, name: name.slice(0, 80) }),
      ),
    );

  const files = matchPaths(loadedPaths ?? [], at.query).map((path): Entry => {
    const slash = path.lastIndexOf("/");
    return {
      key: `file:${path}`,
      group: t("Files"),
      icon: <Icon icon={FileText} size={17} color={gray} />,
      label: path.slice(slash + 1),
      note: slash > 0 ? path.slice(0, slash) : undefined,
      markdown: draftLink(tokenMention(`@${path}`)),
    };
  });

  const entries = [...computers, ...models, ...threads, ...remote, ...files];
  const loading = !!pathsKey && !loadedPaths;
  if (entries.length === 0 && !loading) return { takes };
  // A space may just be the sentence going on, as in "thanks @claude ", so Return is a new line.
  const waits = /\s$/.test(at.query);
  return {
    takes,
    menu: {
      from: at.from,
      to: cursor!,
      entries,
      loading,
      first: waits || entries[0]?.disabled ? undefined : entries[0],
    },
  };
}

/** The menu's rows, under a heading for each kind. */
export function MentionRows({ menu, onPick }: { menu: MentionMenu; onPick: (entry: Entry) => void }) {
  const c = useColors();
  return (
    <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 280 }} contentContainerStyle={styles.rows}>
      {menu.entries.map((e, i) => (
        <View key={e.key}>
          {e.group !== menu.entries[i - 1]?.group && (
            <T faint accessibilityRole="header" style={styles.group}>
              {e.group}
            </T>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[e.label, e.note, e.where?.name].filter(Boolean).join(", ")}
            accessibilityState={{ disabled: !!e.disabled }}
            disabled={e.disabled}
            onPress={() => onPick(e)}
            style={({ pressed }) => [
              styles.row,
              (pressed || e === menu.first) && { backgroundColor: c.selected },
              e.disabled && { opacity: 0.5 },
            ]}
          >
            <View style={styles.icon}>{e.icon}</View>
            <T numberOfLines={1} style={styles.label}>
              {e.label}
            </T>
            {e.note && (
              <T faint numberOfLines={1} ellipsizeMode="head" style={styles.note}>
                {e.note}
              </T>
            )}
            <View style={{ flex: 1 }} />
            {e.where?.icon}
            {e.where && (
              <T faint numberOfLines={1} style={styles.where}>
                {e.where.name}
              </T>
            )}
            {e.age && (
              <T faint style={styles.meta}>
                {e.age}
              </T>
            )}
          </Pressable>
        </View>
      ))}
      {menu.loading && (
        <T faint style={{ fontSize: 14, paddingHorizontal: 10, paddingVertical: 10 }}>
          {t("Loading files…")}
        </T>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  rows: { padding: 6 },
  group: { fontSize: 12, lineHeight: 16, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 42, paddingHorizontal: 10, borderRadius: 12, borderCurve: "continuous" },
  icon: { width: 20, alignItems: "center" },
  label: { fontSize: 15, flexShrink: 1 },
  note: { fontSize: 13, flexShrink: 2 },
  where: { fontSize: 13, maxWidth: 110 },
  meta: { fontSize: 13, marginLeft: 2 },
});
