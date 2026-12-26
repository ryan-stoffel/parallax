// electron-builder's `beforeBuild` hook. `false` tells it that nothing in node_modules needs to be
// rebuilt or packaged, since the build bundles every dependency (vite.config.ts, PLX-66). Otherwise
// it runs pnpm to look for packages, which took 5 to 9 s of each Windows build to find none
// (PLX-1881). Should package.json ever list packages to ship, it looks.
import { readFileSync } from "node:fs";
import path from "node:path";

export default ({ appDir }) => {
  const { dependencies, optionalDependencies } = JSON.parse(
    readFileSync(path.join(appDir, "package.json"), "utf8"),
  );
  return Boolean(dependencies ?? optionalDependencies);
};
