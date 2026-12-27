// The docs' home. Its search field sits on a keyboard that src/deck.js draws, and src/docs.js runs both.
// Without them it is a page of links, with a picture of the keyboard.
import { escape } from "./markdown.mjs";
import { shell, short } from "./page.mjs";

/** The way to a first thread. Each step's words are checked against the app and the README. */
export const STEPS = [
  ["Install the app", "On a Mac with Apple silicon, Windows, or Linux. The app finds its own updates after that.", ["Install Parallax", "/docs/start/install"]],
  ["Sign in to an agent", "On its first launch the app looks for coding agents on your computer, and installs or signs in to the ones you pick.", ["Sign in to a provider", "/docs/start/sign-in"]],
  ["Add a repository", "One on your computer, one from GitHub, or a new one. Choose Add repository in the sidebar.", ["Your first thread", "/docs/start/first-thread"]],
  ["Say what you want", "The agent works in a new worktree, so your own checkout stays as it is. Read its diff when it's done.", ["New threads", "/docs/threads/new-threads"]],
];

/** Things people come to do, each with the page that says how. They stand in two columns, so an even number. */
export const TASKS = [
  ["Sign in to Claude Code, Codex, or another agent", "/docs/start/sign-in"],
  ["Use several accounts with one provider", "/docs/providers/accounts"],
  ["Run threads on a server", "/docs/computers/connect#in-a-terminal"],
  ["Fix a computer that won't connect", "/docs/help/connect"],
  ["Approve a command from my phone", "/docs/phone-and-browser/phone"],
  ["Hand a big job to several agents", "/docs/orchestrators/start"],
  ["Run a prompt on a schedule", "/docs/automation/schedules"],
  ["Undo what a turn changed", "/docs/threads/checkpoints#go-back-to-before-a-turn"],
  ["Merge a pull request from the app", "/docs/git/pull-requests"],
  ["Look up a keyboard shortcut", "/docs/threads/shortcuts"],
  ["Turn off usage events", "/docs/security/usage-events"],
  ["Uninstall Parallax", "/docs/start/uninstall"],
];

export function home({ groups, pages, has }) {
  const steps = STEPS.map(([title, text, [label, to]], i) => `
          <li><span class="num" aria-hidden="true">${i + 1}</span><div><h3>${escape(title)}</h3><p>${escape(text)}</p>${has(to) ? `<a href="${to}">${escape(label)}</a>` : ""}</div></li>`);
  const tasks = TASKS.filter(([, to]) => has(to)).map(([label, to]) => `
          <li><a href="${to}">${escape(label)}</a></li>`);
  const index = groups.map(({ title, sections }) => `
        <section class="shelf">
          <h3>${escape(title)}</h3>
          <ul>${sections.map((section) => `
            <li>
              <h4><a href="${section.pages[0].url}">${escape(section.title)}</a></h4>
              <p>${escape(section.summary)}</p>
              <ul>${section.pages.slice(1).map((page) => `<li><a href="${page.url}">${escape(short(page))}</a></li>`).join("")}</ul>
            </li>`).join("")}
          </ul>
        </section>`);
  return shell({
    path: "/docs",
    title: "Parallax docs",
    description: "How to install, use, and connect Parallax: the desktop app, the phone app, the browser, the terminal, and the computers your agents run on.",
    name: "docs-home",
    body: `<main id="main" tabindex="-1">
      <section class="look" id="look">
        <div class="stand">
          <div class="say">
            <h1>Look it up. <span>Or start from the top.</span></h1>
            <p class="sub">The Parallax documentation, ${pages.length} pages of it.</p>
          </div>
          <div class="found" id="found" hidden></div>
        </div>
        <div class="field" id="field" hidden></div>
        <div class="deck" id="deck" aria-hidden="true">
          <picture><source media="(max-width: 760px)" srcset="/art/deck-slim.webp"><img class="still" src="/art/deck.webp" alt="" width="1600" height="668"></picture>
        </div>
      </section>

      <section class="first" id="first">
        <h2>From nothing <span>to a running thread.</span></h2>
        <ol>${steps.join("")}
        </ol>
      </section>
${tasks.length ? `
      <section class="tasks" id="tasks">
        <h2>I want to</h2>
        <ul>${tasks.join("")}
        </ul>
      </section>
` : ""}
      <section class="all" id="all">
        <h2>Everything <span>in the docs.</span></h2>${index.join("")}
      </section>
    </main>`,
  });
}
