import { t } from "i18next";
import { Target } from "lucide-react";

import { Pill, pillCard } from "./Pill";

/** The goal the run is working toward, over the composer while it runs. It opens the whole of it. */
export function GoalPill({ objective }: { objective: string }) {
  return (
    <Pill
      name={t("Goal")}
      icon={<Target />}
      label={objective}
      title={t("Pursuing goal")}
      panel={
        <div className={`${pillCard} px-4 py-3`}>
          <p className="mb-1 font-medium">{t("Pursuing goal")}</p>
          <p className="break-words whitespace-pre-wrap text-muted-foreground">{objective}</p>
        </div>
      }
    />
  );
}
