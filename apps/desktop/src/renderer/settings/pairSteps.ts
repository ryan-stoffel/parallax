// The phone's pairing steps, which its PairScreen shows. They are here so connectionsPage.test.tsx
// can compare their names with Sharing & access without the phone's packages.

import { t } from "i18next";

export const pairSteps = () =>
  t(
    "On your computer, open Settings › {{page}}, turn on {{setting}} and choose {{button}}. Pick it here and enter the code it shows. A paired phone has full control of that computer.",
    { page: t("Sharing & access"), setting: t("Network access"), button: t("Pair a device") },
  );
