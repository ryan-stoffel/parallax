// The prompt each thread started on this phone began with, by its run id, so the thread's page can
// show it as the first message the moment it opens, before its transcript loads.
import type { Named } from "./mentions";

/** A prompt's text, and what it names. */
type Prompt = { text: string } & Named;

const prompts = new Map<string, Prompt>();

/** Keeps `prompt` as what thread `runId` started with. */
export const setStarted = (runId: string, prompt: Prompt) => void prompts.set(runId, prompt);

/** What thread `runId` started with here, if it started on this phone since the app opened. */
export const startedPrompt = (runId: string) => prompts.get(runId);
