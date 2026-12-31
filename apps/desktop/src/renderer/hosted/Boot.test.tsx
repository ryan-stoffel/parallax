// @vitest-environment happy-dom
import { t } from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vite-plus/test";

import { setLanguage } from "../../i18n";
import { Boot } from "./Boot";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(async () => {
  document.body.innerHTML = "";
  await setLanguage("en");
});

const steps = () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<Boot screen={{ kind: "link" }} act={() => {}} />));
  const text = [...document.querySelectorAll("li")].map((li) => li.textContent);
  act(() => root.unmount());
  return text;
};

test("the first screen says where the link is, by the settings page's own names (PLX-1999)", async () => {
  expect(steps()).toEqual([
    "Open Parallax on one of your computers.",
    "In Settings › Sharing & access, turn on Parallax on the web.",
    "Choose Show link beside Open in a browser from anywhere, then open its link in this browser or scan its QR code with this device.",
  ]);
  // In another language the names are that language's page, switch, button and row.
  await setLanguage("de");
  const [, page, link] = steps();
  expect(page).toContain(`${t("Settings")} › ${t("Sharing & access")}`);
  expect(page).toContain(t("Parallax on the web"));
  expect(link).toContain(t("Show link"));
  expect(link).toContain(t("Open in a browser from anywhere"));
  expect(t("Sharing & access")).toBe("Freigabe & Zugriff");
});
