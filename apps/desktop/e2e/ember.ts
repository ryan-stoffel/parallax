import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import { expect, type Page } from "@playwright/test";

import { uuidv7 } from "../src/renderer/uuidv7";
import { plxd } from "./launch";

/** Connects, then creates and starts the orchestrator "ember" in a new repository. */
export async function startEmber(page: Page) {
  const request = async <T>(method: string, params: object) => {
    const answer = (await page.evaluate(
      `window.parallax.request("local", ${JSON.stringify(method)}, ${JSON.stringify(params)})`,
    )) as { result?: T; error?: unknown };
    expect(answer.error).toBeUndefined();
    return answer.result as T;
  };
  await expect
    .poll(() => page.evaluate(`window.parallax.connectionState("local").then((s) => s.status)`))
    .toBe("connected");

  const repo = path.join(mkdtempSync(path.join(tmpdir(), "parallax-e2e-repo-")), "ember");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  // The repository's own, as its threads commit too and a CI runner has no global one.
  execFileSync("git", ["-C", repo, "config", "user.name", "parallax"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "parallax@localhost"]);
  execFileSync("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "Start"]);

  await request("accounts/defaults/set", {
    role: "orchestrator",
    account: { kind: "subscription", backend: "fake" },
  });
  const id = uuidv7();
  await request("orchestrator/create", { id, name: "ember", repoPath: repo });
  const { run } = await request<{ run: { id: string } }>("orchestrator/start", {
    orchestrator: id,
    runId: uuidv7(),
    prompt: "Plan it.",
  });

  // The requests above went around the app's state, so it reads them anew.
  await page.reload();
  return { request, id, run };
}

/** Calls plxd at `dataDir` past the app, for what only an agent asks of it, such as `land/queue`. */
export async function direct<T>(dataDir: string, method: string, params: object): Promise<T> {
  const attach = spawn(plxd, ["attach"], { env: { ...process.env, PLXD_DATA_DIR: dataDir } });
  try {
    const answered = new Promise<{ result?: T; error?: unknown }>((resolve) =>
      createInterface({ input: attach.stdout }).on("line", (line) => {
        const message = JSON.parse(line) as { id?: number; result?: T; error?: unknown };
        if (message.id === 2) resolve(message);
      }),
    );
    const send = (id: number, method: string, params: object) =>
      attach.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const protocol = { min: 1, max: 1 };
    send(1, "initialize", { protocol, client: { name: "e2e", version: "0" }, capabilities: {} });
    send(2, method, params);
    const answer = await answered;
    expect(answer.error).toBeUndefined();
    return answer.result as T;
  } finally {
    attach.kill();
  }
}
