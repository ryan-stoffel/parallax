import { t } from "i18next";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import { useShortcutLabel } from "./keybindings";
import { Pill } from "./Pill";

/**
 * Over a child thread's composer: whose child it is, which it opens (an orchestrator's chat, or the
 * parent thread). An orchestrator's child passes its orchestrator's icon.
 */
export function ChildPill({
  name,
  icon,
  onOpen,
}: {
  name: string;
  icon?: ReactNode;
  onOpen: () => void;
}) {
  const keys = useShortcutLabel("parentThread");
  return (
    <Pill
      name={t("Child thread")}
      icon={<ArrowLeft />}
      label={
        <span className="flex min-w-0 items-center gap-1.5">
          {icon}
          <span className="truncate">{name}</span>
        </span>
      }
      title={keys ? t("Open parent ({{keys}})", { keys }) : t("Open parent")}
      onClick={onOpen}
    />
  );
}
