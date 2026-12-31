// The provider instances a computer offers a thread, as the desktop's model catalog lists them
// (models.ts): each one's models, effort, and access levels, from `providers/list`.
import { useEffect, useState } from "react";

import type { AgentPermission, ProvidersListResult } from "../../desktop/src/protocol/generated/protocol";
import { instanceModels, models as builtIn, type Model } from "../../desktop/src/renderer/catalog";
import { canRun, type Catalog } from "../../desktop/src/renderer/modelMentions";
import { accountLabel } from "../../desktop/src/renderer/providerKinds";
import { memory } from "../../desktop/src/renderer/stored";
import type { Computer } from "./fleet";

/**
 * A provider instance a thread can run on, as the desktop's catalog has it (models.ts): its
 * models, whether it takes an effort, and its access levels.
 */
export interface Offer {
  id: string;
  name: string;
  /** Its kind, such as `claude`, which picks its mark (logos.tsx). */
  kind: string;
  models: Model[];
  efforts: boolean;
  permissions: AgentPermission[];
  /** Whether it can run an orchestrator. */
  orchestrator: boolean;
  /** Its account's name in the `@` menu. Unset on the built-in ones shown until the list loads. */
  label?: string;
  /** Set on one threads can't run on now, as signed out. */
  stopped?: boolean;
}

/**
 * `offers` as the catalog `@` names models from (0110), by the desktop's rules (`catalogOf`). Empty
 * until the computer's list loads, since it may not have the built-in ones.
 */
export function mentionCatalog(hostId: string, shown: Offer[]): Catalog {
  const offers = shown.filter((o) => o.label !== undefined);
  const running = offers.filter((o) => !o.stopped);
  const anyRuns = running.some((o) => o.models.length > 0);
  return {
    hostId,
    instances: offers.map((o) => ({
      id: o.id,
      name: o.label!,
      own: o.name,
      kind: o.kind,
      enabled: true,
      permissions: o.permissions,
      efforts: o.efforts,
      orchestrator: o.orchestrator,
    })),
    models: (anyRuns ? running : offers).flatMap((o) => o.models),
    known: offers.flatMap((o) => o.models),
  };
}

export const allAccess: AgentPermission[] = ["manual", "edit", "auto", "plan", "bypass"];

/** Each provider instance's kind, by `computer/instance`, as last listed, for a model's mark. */
export const instanceKinds = memory<Readonly<Record<string, string>>>({});

/** The provider instances on `computer` (`providers/list`), or on an older plxd, the built-in three. */
export function useOffers(computer: Computer | undefined): Offer[] {
  const [listed, setListed] = useState<{ id: string; providers: ProvidersListResult["providers"] }>();
  const id = computer?.machine.id;
  const providers = computer?.connectedNow && "providers" in (computer.view.capabilities ?? {});
  useEffect(() => {
    if (!id || !providers) return;
    let live = true;
    void window.parallax.request(id, "providers/list", { refresh: false }).then((answer) => {
      if ("error" in answer) return;
      const { providers } = answer.result;
      instanceKinds.set({
        ...instanceKinds.get(),
        ...Object.fromEntries(providers.map((p) => [`${id}/${p.instance.id}`, p.instance.kind])),
      });
      if (live) setListed({ id, providers });
    });
    return () => {
      live = false;
    };
  }, [id, providers]);
  // Another computer's list is never this one's.
  if (listed && listed.id === id)
    return listed.providers
      .filter((info) => info.instance.enabled)
      .map((info) => ({
        id: info.instance.id,
        name: info.instance.name,
        kind: info.instance.kind,
        models: instanceModels(info),
        efforts: info.efforts,
        permissions: info.permissions,
        orchestrator: info.orchestrator,
        label: accountLabel(info),
        stopped: !canRun(info),
      }));
  return [
    { id: "claude", name: "Claude", efforts: true, permissions: allAccess, orchestrator: true },
    { id: "codex", name: "Codex", efforts: true, permissions: ["manual", "edit", "auto", "bypass"], orchestrator: false },
    { id: "cursor", name: "Cursor", efforts: false, permissions: ["edit", "plan", "auto", "bypass"], orchestrator: false },
  ].map((o) => ({ ...o, kind: o.id, models: builtIn.filter((m) => m.provider === o.id) }) as Offer);
}
