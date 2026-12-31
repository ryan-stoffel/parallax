// Opens a view from the URL's hash, since the app's views are plain state with no routes:
// it clicks through the UI as a person would, once each step's button is on screen. Labels go
// through `t`, so it works in any language.
//
//   #orchestrator=parallax                an orchestrator, by its favorite's name
//   #orchestrator=parallax&panel=Agents  and a side panel view, by its name
//   #orchestrator=parallax&agent=Scheduler and a child's chat, by the start of its Overview row
//   #thread=Rework the updater            a plain thread, by its title
//   #settings                             Settings; #usage, the Usage page; #issues, Issues (#issues=none, with no tracker)
//   #connect                              with Parallax Connect set up on three computers
//   #family                               computers on one account, connected with no code; its switches
//                                         for each thing that can be wrong are listed in mockBridge.ts
//   #signedout                            signed out of Parallax, without onboarding
//   #moved                                signed out at launch by the move to production Clerk
//   #accountmove=moving                   the move to production accounts at a step (mockBridge.ts)

import { t } from "i18next";

/** An element to click, `true` when there is nothing to do, or nothing while it isn't there yet. */
type Step = () => HTMLElement | true | null | undefined;

const byText = (root: ParentNode | null, selector: string, text: string) =>
  root &&
  [...root.querySelectorAll<HTMLElement>(selector)].find((el) =>
    el.textContent?.trim().toLowerCase().startsWith(text.toLowerCase()),
  );
const byLabel = (label: string) =>
  document.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(t(label))}"]`);
const panel = () => document.querySelector<HTMLElement>(`aside[aria-label="${t("Side panel")}"]`);

/** Clicks each step's element in turn, waiting up to 5 s for it to show up. */
async function run(steps: Step[]) {
  for (const step of steps) {
    const deadline = Date.now() + 5000;
    let el = step();
    while (!el && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      el = step();
    }
    if (!el) return console.warn("preview: couldn't follow the hash at", String(step));
    if (el === true) continue;
    el.click();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

function openPanelView(name: string): Step[] {
  return [
    () => (panel()?.checkVisibility() ? true : byLabel("Show side panel")),
    () =>
      byText(panel(), `ul[aria-label="${t("Open views")}"] button`, name) ??
      byText(panel(), 'nav[aria-labelledby="side-panel-views"] button', name) ??
      panel()?.querySelector<HTMLElement>("#side-panel-open-view"),
    () =>
      byText(panel(), 'nav[aria-labelledby="side-panel-views"] button', name) ??
      byText(panel(), `ul[aria-label="${t("Open views")}"] button[aria-current]`, name),
  ];
}

export function openFromHash() {
  const hash = decodeURIComponent(location.hash.slice(1));
  if (!hash) return;
  const params = new URLSearchParams(hash);
  const steps: Step[] = [];
  // The profile menu's Settings, as with Issues below.
  if (params.has("settings"))
    steps.push(() => byText(document, '[role="menuitem"]', t("Settings")));
  if (params.has("usage")) steps.push(() => byLabel("Usage"));
  // The profile menu's Issues, which a click reaches while the menu is shut.
  if (params.has("issues")) steps.push(() => byText(document, '[role="menuitem"]', t("Issues")));
  const orchestrator = params.get("orchestrator");
  if (orchestrator)
    steps.push(
      // The Projects drawer (PLX-1043), opened unless it is.
      () => {
        const drawer = [...document.querySelectorAll("#sidebar details")].find((d) =>
          d.querySelector("summary")?.textContent?.startsWith(t("Projects")),
        );
        return drawer?.hasAttribute("open") ? true : drawer?.querySelector("summary");
      },
      () =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '#sidebar li[data-kind="orchestrator"] button[data-row]',
          ),
        ].find(
          (el) =>
            el.querySelector("[data-title]")?.textContent?.toLowerCase() ===
            orchestrator.toLowerCase(),
        ),
    );
  const thread = params.get("thread");
  if (thread)
    steps.push(() =>
      [...document.querySelectorAll<HTMLElement>(`ul[aria-label="${t("Threads")}"] *`)].find(
        (el) => el.childElementCount === 0 && el.textContent?.trim() === thread,
      ),
    );
  const agent = params.get("agent");
  if (agent)
    steps.push(
      () => document.querySelector<HTMLElement>(`section[aria-label="${t("Agents")}"] > button`),
      () => byText(document, "[popover] button", agent),
    );
  const view = params.get("panel");
  if (view) steps.push(...openPanelView(view));
  void run(steps);
}
