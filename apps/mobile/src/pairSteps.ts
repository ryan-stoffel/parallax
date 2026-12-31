// The pairing screen's steps. Each name is as the desktop app's Sharing & access shows it, which
// that app's connectionsPage.test.tsx checks, so this file imports nothing.
export const pairSteps = (t: (text: string, values: Record<string, string>) => string) =>
  t(
    "On your computer, open Settings › {{page}}, turn on {{setting}} and choose {{button}}. Pick it here and enter the code it shows. A paired phone has full control of that computer.",
    { page: t("Sharing & access", {}), setting: t("Network access", {}), button: t("Pair a device", {}) },
  );
