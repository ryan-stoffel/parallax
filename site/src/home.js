// Runs the home page: its download buttons and terminal, and its models where the browser can draw
// them. Without that, or without WebGL, the page shows a picture of each instead, and reads the same.
import { downloads, system } from "./get.js";
import { terminal } from "./terminal.js";

const probe = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
let stage;
downloads(
  String(probe?.getParameter(probe.RENDERER) ?? ""),
  terminal(() => stage, () => Boolean(system?.startsWith("windows"))),
);

if (probe && "DecompressionStream" in window) {
  probe.getExtension("WEBGL_lose_context")?.loseContext();
  import("./stage.js").then(async (loaded) => {
    await loaded.start();
    stage = loaded;
  }).catch((error) => console.warn(error));
}
