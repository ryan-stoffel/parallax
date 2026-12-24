import { t } from "i18next";
import { use, useEffect, useState } from "react";

import type { Orchestrator } from "../../protocol/generated/protocol";
import { useHosts, type Host } from "../hosts";
import { orchestratorPrefs } from "../prefs";
import { ProjectIcon } from "../Sidebar";
import type { ThreadsView } from "../threads";
import { Picker } from "../ui";
import { Leaving } from "./leaving";
import {
  AccessSection,
  autonomyDetail,
  autonomyOptions,
  GeneralSection,
  LandingSection,
  LimitsSection,
  ModelsSection,
  NotificationsSection,
  useSaves,
} from "./orchestratorSections";
import {
  allHosts,
  HostPicker,
  ListHeading,
  ListItem,
  ListPane,
  moveTab,
  PageTitle,
  Row,
  Section,
  Switch,
} from "./parts";

const newOnes = "new";

/** What search can pick on New orchestrators' pane, rather than an orchestrator's. */
const defaultAnchors = ["full-access", "autonomy", "defaults"];

/**
 * Settings > Orchestrators: on the left, what a new orchestrator starts with and the orchestrators of
 * every computer, or the one picked, and on the right the chosen one's settings, which save as they change.
 */
export function OrchestratorSettings({
  listed,
  focus,
}: {
  listed: { host: Host; view: ThreadsView }[];
  /** The setting search picked, which may be one only an orchestrator's pane has. */
  focus?: { anchor: string };
}) {
  const hosts = useHosts();
  const [scope, setScope] = useState(allHosts);
  const [chosen, setChosen] = useState(newOnes);
  const { leave } = use(Leaving);
  const entries = listed
    .filter((l) => scope === allHosts || l.host.id === scope)
    .flatMap(({ host, view }) =>
      view.state.orchestrators.map((orchestrator) => ({ host, view, orchestrator })),
    );
  const keyOf = (e: (typeof entries)[number]) => `${e.host.id}/${e.orchestrator.id}`;
  const named = new Set(entries.map((e) => e.host.id)).size > 1;
  const current = entries.find((e) => keyOf(e) === chosen);
  const first = entries[0] && keyOf(entries[0]);
  useEffect(() => {
    if (focus && first) setChosen(defaultAnchors.includes(focus.anchor) ? newOnes : first);
  }, [focus]);

  return (
    <ListPane
      bar={
        <HostPicker
          hosts={hosts}
          value={scope}
          onChange={(to) => leave(() => setScope(to))}
          always
          all
        />
      }
      list={
        <div
          role="tablist"
          aria-label={t("Orchestrators")}
          aria-orientation="vertical"
          onKeyDown={moveTab}
        >
          <div className="pt-2">
            <ListItem
              chosen={!current}
              onClick={() => leave(() => setChosen(newOnes))}
              title={t("New orchestrators")}
              detail={t("What each one starts with")}
            />
          </div>
          <ListHeading>{t("Orchestrators")}</ListHeading>
          {entries.map((e) => {
            const { orchestrator: o } = e;
            const place = o.repoPath
              ? o.repoPath.slice(o.repoPath.lastIndexOf("/") + 1)
              : t("No repository");
            return (
              <ListItem
                key={keyOf(e)}
                chosen={e === current}
                onClick={() => leave(() => setChosen(keyOf(e)))}
                icon={<ProjectIcon icon={o.icon} />}
                title={o.name}
                detail={named ? `${e.host.name} · ${place}` : place}
              />
            );
          })}
          {entries.length === 0 && (
            <p className="px-4 py-2 text-meta text-faint-foreground">{t("None yet.")}</p>
          )}
        </div>
      }
    >
      <div className="mx-auto max-w-3xl px-8 pt-6 pb-16">
        {current ? (
          <OrchestratorPane
            key={keyOf(current)}
            hostId={current.host.id}
            orchestrator={current.orchestrator}
            view={current.view}
          />
        ) : (
          <NewOrchestrators />
        )}
      </div>
    </ListPane>
  );
}

/** What New orchestrator's form starts with. */
function NewOrchestrators() {
  const prefs = orchestratorPrefs.use();
  return (
    <>
      <PageTitle title={t("New orchestrators")}>
        {t("What a new orchestrator's form starts with. Its form can change each one.")}
      </PageTitle>
      <Section title={t("Defaults")}>
        <Row
          title={t("Full access")}
          description={t(
            "It and its children run without asking. Off, they stay in Auto, which asks before risky commands.",
          )}
        >
          <Switch
            label={t("Full access")}
            checked={prefs.fullAccess}
            onChange={(fullAccess) => orchestratorPrefs.set({ ...prefs, fullAccess })}
          />
        </Row>
        <Row title={t("Autonomy")} description={autonomyDetail(prefs.autonomy)}>
          <Picker
            field
            label={t("Autonomy")}
            value={prefs.autonomy}
            onChange={(value) =>
              orchestratorPrefs.set({ ...prefs, autonomy: value as typeof prefs.autonomy })
            }
            options={autonomyOptions()}
            align="end"
            className="w-44"
            panelClassName="w-[24rem]"
          />
        </Row>
      </Section>
    </>
  );
}

/** One orchestrator's settings, each behind the capability that takes it. */
export function OrchestratorPane({
  hostId,
  orchestrator,
  view,
}: {
  hostId: string;
  orchestrator: Orchestrator;
  view: ThreadsView;
}) {
  const saves = useSaves(orchestrator, view);
  const section = { hostId, orchestrator, saves };
  const { watch } = use(Leaving);
  useEffect(() => {
    watch(saves.settled);
    return () => watch(undefined);
  });
  return (
    <>
      <div className="flex items-start gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-hover">
          <ProjectIcon icon={orchestrator.icon} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <PageTitle title={orchestrator.name}>
            {orchestrator.repoPath || t("An orchestrator with no repository.")}
          </PageTitle>
        </div>
      </div>
      <GeneralSection {...section} />
      <ModelsSection {...section} state={view.state} />
      <NotificationsSection {...section} />
      <AccessSection {...section} />
      <LimitsSection {...section} />
      <LandingSection
        {...section}
        repoId={view.state.repos.find((r) => r.path === orchestrator.repoPath)?.id}
      />
    </>
  );
}
