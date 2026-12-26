// TEMPORARY (PLX-1883): what the component tests cost without React's stack trace per element.
import { createRequire } from "node:module";

if (process.env.PLX_TMP_NO_STACKS) {
  const React = createRequire(new URL("../../apps/desktop/package.json", import.meta.url))("react");
  Object.defineProperty(
    React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,
    "recentlyCreatedOwnerStacks",
    { get: () => 1e4, set() {} },
  );
}
