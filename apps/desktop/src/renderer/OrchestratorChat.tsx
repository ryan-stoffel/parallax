import { t } from "i18next";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { ContextFile, Orchestrator, PromptImage } from "../protocol/generated/protocol";
import { AgentChat, RequestPills, TranscriptView } from "./AgentChat";
import { queueOf, useAnswers, type Asked } from "./Approval";
import { Composer } from "./Composer";
import { offlineReason, useConnectedNow, useShownConnection } from "./ConnectionStatus";
import type { Host } from "./hosts";
import { describeError } from "./errors";
import { useIconTone } from "./iconTone";
import { imageCaps } from "./images";
import { uploadBytes } from "./uploads";
import { useCatalog, type Provider, type RunOptions } from "./models";
import { notify } from "./notifications";
import { OrchestratorWelcome, type JustGiven } from "./OrchestratorWelcome";
import { newThreadPrefs, type RepoPrefs } from "./prefs";
import { accountOptions, defaultBackend } from "./settings/shared";
import { RefMenu } from "./RefMenu";
import { Pills } from "./Pill";
import { Branch, Computer } from "./ThreadBar";
import type { ThreadsView } from "./threads";
import type { ThreadLinks } from "./threadContext";
import { uuidv7 } from "./uuidv7";

/**
 * An orchestrator chat (0024). Until its first message the orchestrator greets the user and offers
 * ways to begin (0112), and sending starts it, showing the message with the transcript's loader at
 * once. From
 * then on it is the orchestrator run's `AgentChat`, so replies, Stop, and the transcript work as a
 * thread's do. Every message goes to the orchestrator, which starts the orchestrator's children
 * (0042). Its children and inbox stay in the thread details and side panel. Key it by host and
 * orchestrator.
 */
export function OrchestratorChat(props: ComponentProps<typeof Chat>) {
  // The user's messages in it take its icon's color (0114).
  const tone = useIconTone(props.orchestrator.icon);
  return (
    <div data-chat-tone className="contents" style={{ "--chat-tone": tone } as CSSProperties}>
      <Chat {...props} />
    </div>
  );
}

function Chat({
  hostId,
  host,
  repo,
  orchestrator,
  prompt,
  startOrchestrator,
  updateOrchestrator,
  others,
  threadLinks,
  settingsClosed,
  given,
  justMade,
  suggest,
  onSuggest,
  focused = true,
  compose,
  onComposed,
  asks,
  onFork,
}: {
  hostId: string;
  host?: Host;
  /** The repo entry at the orchestrator's repository, whose branches its picker lists. */
  repo?: string;
  orchestrator: Orchestrator;
  /** The orchestrator's first message, shown until its transcript loads. */
  prompt?: string;
  startOrchestrator: ThreadsView["startOrchestrator"];
  updateOrchestrator: ThreadsView["updateOrchestrator"];
  /** Permission requests the orchestrator's subagents wait on, pinned over the composer (PLX-196). */
  others?: readonly Asked[];
  /** The open host's threads, as a thread's chat gets them: its pages, files, and thread chips need them. */
  threadLinks: ThreadLinks;
  /** How many times Settings has closed. The default is read again each time, as it may have changed there. */
  settingsClosed?: number;
  /** What it was given, which its greeting names, or undefined until that's known. */
  given?: readonly ContextFile[] | JustGiven;
  /** The user just made it and came here to begin, so the composer takes focus. */
  justMade?: boolean;
  /** A message to put in the composer, from the greeting or the side panel's Context tab. */
  suggest?: { text: string };
  onSuggest: (text: string) => void;
  /** Whether it was used last, rather than its thread's chat open in the side panel. */
  focused?: boolean;
  /** A message for its agent from outside the chat, such as the PR view's (`AgentChat`). */
  compose?: { text: string; send: boolean };
  onComposed?: () => void;
  /** What its threads wait on the user for, over the composer (AskCard.tsx). */
  asks?: ReactNode;
  /** Forks it at one of its messages, into an orchestrator of its own. */
  onFork?: ComponentProps<typeof AgentChat>["onFork"];
}) {
  const connection = useShownConnection(hostId);
  const connected = connection?.status === "connected";
  const connectedNow = useConnectedNow(hostId);
  // The first message's run id, reused when it's sent again after failing (0007).
  const [runId] = useState(uuidv7);
  // The messages sent while the orchestrator starts, the first one first, shown as on their way.
  const [starting, setStarting] = useState<{ text: string; images: PromptImage[] }[]>();
  // The first message's start, which messages sent meanwhile wait on.
  const starts = useRef<Promise<string | undefined>>(undefined);
  // The orchestrator run this chat last started, set before it does so its chat opens as starting.
  const [started, setStarted] = useState<string>();
  // The orchestrator default's backend, whose models and efforts the first message offers.
  const [backend, setBackend] = useState<string>();
  const catalog = useCatalog(hostId);
  const prefs = newThreadPrefs.use();
  // Before there's an orchestrator, subagents started by hand still ask here (PLX-196).
  const { answers, answer, dismiss } = useAnswers(hostId);
  const asked = useMemo(() => queueOf(others ?? [], answers), [others, answers]);
  useEffect(() => {
    if (!connected || !connectedNow) return;
    let live = true;
    void defaultBackend(hostId, "orchestrator").then((b) => live && setBackend(b));
    return () => {
      live = false;
    };
  }, [hostId, connected, connectedNow, settingsClosed]);

  // On a plxd with an integration branch, the picker sets the base branch new children's work is
  // cut from (0045). The orchestrator's checkout keeps its branch: nothing switches it yet.
  const pickBase =
    repo !== undefined &&
    connected &&
    "integrationBranch" in connection.capabilities &&
    "repoRefs" in connection.capabilities;
  const branch = pickBase ? (orchestrator.baseBranch ?? orchestrator.branch) : orchestrator.branch;
  // The orchestrator runs in the orchestrator's repository, on its checkout (0027).
  const tab = (
    <>
      {host && <Computer host={host} />}
      {pickBase ? (
        <RefMenu
          hostId={hostId}
          repo={repo}
          checkout
          value={branch}
          onChange={(baseBranch) =>
            void updateOrchestrator(orchestrator.id, { baseBranch }).then(
              (error) =>
                error &&
                notify({
                  key: `base-branch/${orchestrator.id}`,
                  tone: "error",
                  title: t("Couldn't change the base branch"),
                  body: error,
                }),
            )
          }
        />
      ) : (
        branch && <Branch name={branch} title={branch} />
      )}
    </>
  );

  // Starts the orchestrator as run `id`. With no orchestrator account on the host, the run gets the
  // host's first Claude account, its login before its keys (0004). An orchestrator with a mode runs
  // in it (0042), so it gets no permission.
  const start = async (
    id: string,
    text: string,
    { model, effort, permission, account }: RunOptions,
    images: PromptImage[],
  ) => {
    setStarted(id);
    const options = {
      model,
      effort,
      ...(!orchestrator.permission && { permission }),
      ...(account && { account }),
    };
    let error = await startOrchestrator(orchestrator.id, id, text, images, options);
    const kind = error?.data?.kind;
    // Another provider's model would mean nothing to a Claude account.
    const elsewhere = account?.kind === "subscription" && account.backend !== "claude";
    if (!elsewhere && (kind === "noDefaultAccount" || kind === "accountNotFound")) {
      const accounts = await accountOptions(hostId);
      if (typeof accounts === "string") return accounts;
      const first = accounts[0];
      if (!first)
        return t(
          "No account can run the orchestrator yet. Sign in to Claude Code, or add an API key, then try again.",
        );
      error = await startOrchestrator(orchestrator.id, id, text, images, {
        ...options,
        account: first.account,
      });
    }
    return error && describeError(error);
  };

  if (orchestrator.run)
    return (
      <AgentChat
        key={orchestrator.run}
        hostId={hostId}
        runId={orchestrator.run}
        prompt={prompt}
        going={started === orchestrator.run}
        tab={tab}
        orchestratorMode={orchestrator.permission}
        threadLinks={threadLinks}
        next={orchestrator.runModel}
        suggest={suggest}
        voiceFocused={focused}
        orchestrator
        placeholder={t("Message {{name}}…", { name: orchestrator.name })}
        compose={compose}
        onComposed={onComposed}
        asks={asks ? () => asks : undefined}
        onFork={onFork}
      />
    );

  // The first message starts the orchestrator. One sent while it starts waits for it, then goes
  // to its queue, so messages can be sent back to back from the first.
  const send = async (text: string, options: RunOptions, images: PromptImage[]) => {
    const message = { text, images };
    setStarting((sent) => [...(sent ?? []), message]);
    if (!starts.current) {
      starts.current = start(runId, text, options, images);
      const failed = await starts.current;
      if (failed) {
        starts.current = undefined;
        setStarting(undefined);
      }
      return failed;
    }
    const failed = await starts.current;
    if (failed) return failed;
    // The new run keeps the first message's model and effort.
    const sent = await window.parallax.request(hostId, "orchestration/dispatch", {
      type: "message.dispatch",
      threadId: runId,
      messageId: uuidv7(),
      text,
      ...(images.length > 0 && { images }),
      dispatchMode: { type: "queue_after_active" },
    });
    if ("error" in sent)
      notify({
        tone: "error",
        title: t("Couldn't send a message"),
        body: t('"{{text}}" wasn\'t sent: {{error}}', { text, error: describeError(sent.error) }),
      });
    return undefined;
  };

  let disabledReason = offlineReason(connection);
  if (connected && !("orchestrator" in connection.capabilities))
    disabledReason = t("This host's plxd can't run an orchestrator yet");

  // What the composer offers first: the model its settings chose (0112), else the account new
  // orchestrators start on, whichever provider new threads use.
  const chosen = orchestrator.runModel;
  const startsOn = chosen?.backend ?? backend;
  const defaults: RepoPrefs | undefined = chosen
    ? {
        model: { provider: chosen.backend, id: chosen.model ?? "" },
        ...(chosen.effort && { effort: chosen.effort }),
      }
    : startsOn && prefs.model?.provider !== startsOn
      ? { model: { provider: startsOn, id: "" } }
      : undefined;
  const unavailable: Partial<Record<Provider, string>> = {};
  for (const i of catalog.instances)
    if (!i.orchestrator)
      unavailable[i.id] = t("{{name}} can't run an orchestrator yet.", { name: i.name });

  return (
    <>
      {starting ? (
        // Laid out as AgentChat is, so opening the orchestrator's chat doesn't move anything.
        <TranscriptView
          rows={starting.map((m, i) => ({ kind: "pending", key: `pending:${i}`, ...m }))}
          sent={new Map()}
          live={false}
          orchestrator
        />
      ) : (
        <OrchestratorWelcome orchestrator={orchestrator} given={given} onSuggest={onSuggest} />
      )}
      <div className="mx-auto w-full max-w-3xl px-6 pb-5">
        {/* In the same place while it starts, so a failed start puts the message back. */}
        <Composer
          top={
            <Pills>
              <RequestPills
                asked={asked}
                answers={answers}
                onAnswer={(a, choice, message, filled) => void answer(a, choice, message, filled)}
                onDismiss={dismiss}
                disabledReason={connected ? undefined : t("Connecting to plxd…")}
              />
            </Pills>
          }
          newThread={!starting}
          autoFocus={justMade}
          onSend={send}
          // Hidden while it starts, as the orchestrator's chat keeps its run's.
          backend={starting ? undefined : startsOn}
          waiting={!!chosen}
          repoDefaults={defaults}
          unavailable={unavailable}
          suggest={suggest}
          placeholder={starting ? undefined : t("Ask the orchestrator or describe a task")}
          hostId={hostId}
          connected={connected}
          disabledReason={disabledReason}
          tab={tab}
          imageCaps={imageCaps(connection)}
          uploadBytes={uploadBytes(connection)}
          menus={connected && "composerMenus" in connection.capabilities ? { hostId } : undefined}
          // The orchestrator asks only through a plxd that sends its requests.
          manualDenied={connected && !("approvals" in connection.capabilities) ? "host" : undefined}
          orchestratorMode={orchestrator.permission}
        />
      </div>
    </>
  );
}
