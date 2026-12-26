import { t } from "i18next";
import {
  CircleHelp,
  FileText,
  Goal,
  History,
  Lightbulb,
  ListChecks,
  ListTodo,
  Map,
  SquarePen,
  type LucideIcon,
} from "lucide-react";

import { msg } from "../i18n";
import type { ContextFile, Orchestrator } from "../protocol/generated/protocol";
import { bubble } from "./ChatRows";
import { dayLabel, locale } from "./locale";
import { clockOptions } from "./prefs";
import { useProfile } from "./profile";
import { useMinute } from "./Sidebar";
import { Button } from "./ui/controls";

/** What an orchestrator was given to work from, which its greeting names. */
export interface Given {
  /** What to work on, its brief. */
  goal: boolean;
  /** How many files the user added. */
  files: number;
  /** Its repository's folder name. */
  repo?: string;
}

/** What the form that made it put in, known before its context files are listed. */
export type JustGiven = Pick<Given, "goal" | "files">;

/** What `orchestrator` was given, from its context files or the form that made it. */
export function givenOf(
  orchestrator: Orchestrator,
  from: readonly ContextFile[] | JustGiven,
): Given {
  const repo = orchestrator.repoPath?.split(/[\\/]/).filter(Boolean).at(-1);
  return {
    ...("goal" in from
      ? from
      : {
          goal: from.some((f) => f.path === "brief.md" && f.size > 0),
          files: from.filter((f) => f.path.startsWith("files/")).length,
        }),
    ...(repo && { repo }),
  };
}

/** A way to begin: its button, and the message it puts in the composer for the user to send. */
interface Suggestion {
  icon: LucideIcon;
  /** In English marked with `msg`, as `prompt` is. */
  label: string;
  /** One the user finishes ends in a colon and a space. */
  prompt: string;
}

const plan: Suggestion = {
  icon: ListChecks,
  label: msg("Make a plan"),
  prompt: msg(
    "Break the goal in my brief into steps. Flag dependencies and wait for my approval before starting threads.",
  ),
};
const questions: Suggestion = {
  icon: CircleHelp,
  label: msg("Find open questions"),
  prompt: msg("Read my brief and ask me about any decisions that could change the plan."),
};
const summarize: Suggestion = {
  icon: FileText,
  label: msg("Summarize files"),
  prompt: msg(
    "Summarize the context files I added. Point out any gaps or conflicting requirements.",
  ),
};
const recent: Suggestion = {
  icon: History,
  label: msg("Review recent work"),
  prompt: msg(
    "Review recent commits in this repository. Summarize what changed and suggest one follow-up.",
  ),
};
const map: Suggestion = {
  icon: Map,
  label: msg("Map the repo"),
  prompt: msg("Map the main parts of this repository and explain how they fit together."),
};
const setGoal: Suggestion = {
  icon: Goal,
  label: msg("Set a goal"),
  prompt: msg("Help me turn this into a concrete goal: "),
};
const planTask: Suggestion = {
  icon: ListTodo,
  label: msg("Plan a task"),
  prompt: msg("Propose a plan for this task and wait for my approval: "),
};
const describe: Suggestion = {
  icon: SquarePen,
  label: msg("Describe a task"),
  prompt: msg("Here’s the first task I’d like to discuss: "),
};
const examples: Suggestion = {
  icon: Lightbulb,
  label: msg("Show examples"),
  prompt: msg("Show me three examples of work you can split across threads."),
};

/** Three ways to begin that fit what it was given, the best first. */
export function suggestionsFor({ goal, files, repo }: Given): Suggestion[] {
  if (goal && files > 0) return [plan, summarize, repo ? recent : questions];
  if (goal) return repo ? [plan, recent, questions] : [plan, questions, describe];
  if (files > 0) return repo ? [summarize, recent, setGoal] : [summarize, setGoal, planTask];
  return repo ? [recent, map, planTask] : [setGoal, planTask, examples];
}

/**
 * The greeting's sentence, for `first`, the user's first name. The orchestrator's name is between
 * two `\u0001`, so the page can set it apart wherever a language puts it.
 */
export function greetingFor(orchestrator: string, given: Given, first?: string): string {
  const { goal, files, repo } = given;
  const named = {
    hi: first ? t("Hi {{first}},", { first }) : t("Hi,"),
    name: `\u0001${orchestrator}\u0001`,
  };
  if (goal && files > 0)
    return t(
      "{{hi}} let’s get started on {{name}}. I can use your {{count}} files to plan the work in your brief.",
      {
        ...named,
        count: files,
        defaultValue_one:
          "{{hi}} let’s get started on {{name}}. I can use your {{count}} file to plan the work in your brief.",
      },
    );
  if (goal)
    return t("{{hi}} let’s get started on {{name}}. I can turn your goal into a plan.", named);
  if (files > 0)
    return t(
      "{{hi}} you added {{count}} files to {{name}}. I can read them and suggest where to start.",
      {
        ...named,
        count: files,
        defaultValue_one:
          "{{hi}} you added {{count}} file to {{name}}. I can read it and suggest where to start.",
      },
    );
  if (!repo)
    return t("{{hi}} let’s get started on {{name}}. What would you like to work on?", named);
  // One named for its repository would say the same word twice.
  return repo.toLowerCase() === orchestrator.toLowerCase()
    ? t(
        "{{hi}} let’s get started on {{name}}. I can review recent changes in the repository.",
        named,
      )
    : t("{{hi}} I can review {{repo}} to help start {{name}}.", { ...named, repo });
}

/**
 * What an orchestrator says before its first message (0112): when it was made, a greeting that names
 * it and what the user gave it, and three ways to begin, laid out as a reply is. The app writes it,
 * so it's there at once and costs nothing: no agent has run yet. `onSuggest` puts a suggestion's
 * message in the composer, where the user edits or sends it.
 */
export function OrchestratorWelcome({
  orchestrator,
  given: from,
  onSuggest,
}: {
  orchestrator: Orchestrator;
  /** What it was given (`givenOf`), or undefined until that's known. */
  given?: readonly ContextFile[] | JustGiven;
  onSuggest: (text: string) => void;
}) {
  const now = useMinute();
  const profile = useProfile();
  // It loads in a moment, and a greeting that changed as it did would read as a flicker.
  if (!from) return <div className="min-h-0 flex-1" />;
  const given = givenOf(orchestrator, from);
  const made = Date.parse(orchestrator.createdAt);
  const [before, name, after] = greetingFor(
    orchestrator.name,
    given,
    profile?.firstName.trim() || undefined,
  ).split("\u0001");
  return (
    <section
      aria-label={t("Getting started")}
      className="@container min-h-0 flex-1 overflow-y-auto motion-safe:animate-fade-in"
    >
      <div className="mx-auto w-full max-w-3xl px-10 pt-1.5 pb-6 @max-[30rem]:px-6">
        {!Number.isNaN(made) && (
          <p className="flex items-center gap-3 text-meta text-faint-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
            <time dateTime={orchestrator.createdAt}>
              {t("{{day}} at {{time}}", {
                day: dayLabel(made, now),
                time: new Date(made).toLocaleTimeString(locale(), clockOptions()),
              })}
            </time>
          </p>
        )}
        <p className={`${bubble} mt-5.5 w-fit select-text`}>
          {before}
          <span className="font-medium">{name}</span>
          {after}
        </p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {suggestionsFor(given).map((s) => (
            <li key={s.label}>
              <Button
                size="sm"
                variant="outline"
                title={t(s.prompt)}
                onClick={() => onSuggest(t(s.prompt))}
              >
                <s.icon aria-hidden />
                {t(s.label)}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
