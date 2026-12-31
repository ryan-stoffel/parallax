// Which of the account's other computers take agent work (0101). Pure, so the phone shares it.

import { memory } from "./stored";

/** Whether each other computer has `agentWork` on, by host id, as last read. */
export const agentWorkOn = memory<Readonly<Record<string, boolean>>>({});

/** Reads whether `hostId` has `agentWork` on. */
export async function readAgentWork(hostId: string) {
  const answer = await window.parallax
    .request(hostId, "host/settings/get", {})
    .catch(() => undefined);
  if (answer && "result" in answer)
    agentWorkOn.set({ ...agentWorkOn.get(), [hostId]: !!answer.result.agentWork });
}
