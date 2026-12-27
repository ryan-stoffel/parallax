// Brings the home page's models to life where the browser can draw them. Without it, or without
// WebGL, the page shows a picture of each instead, and reads the same.
const probe = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
if (probe && "DecompressionStream" in window) {
  probe.getExtension("WEBGL_lose_context")?.loseContext();
  import("./stage.js").then(({ start }) => start()).catch((error) => console.warn(error));
}
