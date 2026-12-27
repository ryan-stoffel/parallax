// A Chrome with no window, for the scripts that take pictures: CHROME says where it is.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = mkdtempSync(join(tmpdir(), "stills-"));
const chrome = spawn(process.env.CHROME, ["--headless", "--enable-gpu", "--remote-debugging-port=9391", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
process.on("exit", () => {
  chrome.kill("SIGKILL");
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

let tabs;
for (let i = 0; i < 60 && !tabs; i++) {
  await wait(150);
  tabs = await fetch("http://127.0.0.1:9391/json").then((answer) => answer.json()).catch(() => undefined);
}
const socket = new WebSocket(tabs.find((tab) => tab.type === "page").webSocketDebuggerUrl);
await new Promise((done) => (socket.onopen = done));
const asked = new Map();
socket.onmessage = ({ data }) => {
  const { id, result, error } = JSON.parse(data);
  if (error) asked.get(id)?.[1](new Error(error.message));
  else asked.get(id)?.[0](result);
};
export const send = (method, params = {}) =>
  new Promise((...both) => {
    asked.set(asked.size + 1, both);
    socket.send(JSON.stringify({ id: asked.size, method, params }));
  });
/** Runs `code` in the page with `values`, and gives what it returns. */
export async function run(code, ...values) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${code})(...${JSON.stringify(values)})`, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception.description);
  return result.value;
}
