# Parallax

`plxd`, an open-source Rust host daemon, and an Electron desktop app in `apps/desktop/` ([0022](docs/decisions/0022-desktop-app.md)), for macOS, Windows, and Linux ([0023](docs/decisions/0023-cross-platform.md)). The plan and open questions live in [docs/PLAN.md](docs/PLAN.md). Read it before planning any work. Records in [docs/decisions/](docs/decisions/) supersede the plan where they differ.

## Roles

The session driving this repo acts as senior project manager: it plans, writes issues, assigns work, merges reviewed PRs into `develop`, and delegates implementation and PR review to subagents. Every subagent is a senior specialist and its instructions open with its role:

- Senior software engineer (Rust daemon, desktop app, build tooling)
- Senior QA engineer (test plans, test code, regression checks)
- Senior DevOps engineer (CI/CD, release, packaging)

A subagent owns exactly one issue and works only on that issue's branch.

## Branches

The naming convention has no exceptions, including for small fixes.

| Branch | Purpose | Branches from | Merges into |
| --- | --- | --- | --- |
| `develop` | Default integration branch. A nightly is a snapshot of it; a stable release is one nightly, promoted ([0051](docs/decisions/0051-promote-a-nightly.md)) | | |
| `feature/<ID>-<slug>` | New functionality | `develop` | `develop` |
| `bug/<ID>-<slug>` | Bug fixes | `develop` | `develop` |
| `chore/<ID>-<slug>` | Tooling, deps, CI | `develop` | `develop` |
| `docs/<ID>-<slug>` | Documentation | `develop` | `develop` |
| `hotfix/<ID>-<slug>` | A stable fix that cannot wait for the next nightly to be promoted | `develop` | `develop` |

- Every branch starts from an existing Linear issue and uses its ID. The prefix follows the issue's type label (Feature, Bug, Chore, Docs; Improvement uses `feature/`), whatever its title says. Examples: `feature/PLX-12-connect-app-to-plxd`, `docs/PLX-5-linear-work-record`. Never use Linear's suggested branch name.
- Slugs are lowercase, hyphenated, five words or fewer.
- Commits use Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`) and end with the Linear ID, e.g. `feat: show follow-up messages in a rebuilt transcript (PLX-92)`.
- Commits and PRs are authored as Ryan, with the git identity `Ryan Stoffel <stoffel.thomas.ryan@gmail.com>` and no other email.
- The agent that writes a commit credits itself with one `Co-authored-by` trailer at the end of the commit message, and the squash message keeps it. Claude: `Co-authored-by: Claude <noreply@anthropic.com>`. Cursor: `Co-authored-by: Cursor <cursoragent@cursor.com>`. Any other agent uses the co-author trailer its own tool writes. No other trailers or session links.
- `develop` is protected. Changes land only through pull requests.

## Issues are the record

The Linear project [Parallax](https://linear.app/ryanstoffel/project/parallax-459c0ee45806) is the single place work is tracked ([0021](docs/decisions/0021-linear-work-record.md)); GitHub is for code, PRs, and CI only. Plans, reasoning, decisions, progress, blockers, and questions go in issue comments; nothing important lives only in a local file or chat.

When something comes up mid-work (a bug, a follow-up, a question, out-of-scope work, a flaky test), open a Linear issue for it right away, under its milestone's epic, with labels and a link back to where it came up. Keep the current PR on its own issue.

- Labels: a type (Feature, Bug, Chore, Docs, Improvement), an Area (app, daemon, ci, release), and Blocked when waiting. Priority is Linear's priority field.
- Milestones M0 to M7 are the Linear project's milestones ([0021](docs/decisions/0021-linear-work-record.md)). Each has an epic issue (label Epic), and its tasks are the epic's sub-issues.
- A task issue is small enough for one PR and contains: problem statement, acceptance criteria as a checklist, assigned role, dependencies.
- Working an issue posts three comments in order:
  1. **Plan**: the approach, before any code.
  2. **Progress**: findings, decisions, and dead ends as they happen.
  3. **Handoff**: what changed, how it was tested, what is left open.
- A decision that affects more than one issue gets a record at `docs/decisions/NNNN-title.md`, linked from the issue.
- When work depends on an unanswered question for Ryan, add the Blocked label to the waiting issue and comment the question there, mentioning Ryan, then move on to other work. Do the same for anything only Ryan can do, such as creating a secret. For everything else, choose a reasonable default and record it in the issue.

## Pull requests

- Target `develop`.
- UI text goes through i18next ([0105](docs/decisions/0105-app-languages.md)). A PR that adds or changes it runs `corepack pnpm exec i18next-cli extract` in `apps/desktop` and translates each new string into every file in `apps/desktop/src/i18n/locales`.
- The body follows `.github/pull_request_template.md`: the problem, the fix, a `Linear: <issue URL>` line, and the acceptance criteria as a checklist. Linear's GitHub integration links the PR and marks the issue Done when it merges.
- A separate senior engineer subagent reviews every PR against the acceptance criteria and posts it as a comment review (`gh pr review --comment`; the shared account cannot approve its own PRs). The review opens with `Verdict: ready to merge` or `Verdict: changes needed`.
- When a PR that changes what `plxd` is built from (`daemon/`, `crates/`, `sidecar/`, or the Cargo files) has its "ready to merge" review and is the next one to merge, the project manager runs `gh workflow run release-plxd.yml -f pr=<number>`, so a release right after it finds its `plxd` already built ([0114](docs/decisions/0114-release-plxd-ahead.md)).
- The project manager merges a PR into `develop` once the review says ready and CI is green. Feature, bug, chore, and docs PRs are squash-merged.
- Agents never merge a PR from a fork. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md), and only Ryan merges them.
- Ryan promotes a nightly to stable by running the Release workflow with `channel=stable` ([0051](docs/decisions/0051-promote-a-nightly.md)). A hotfix merges to `develop` like any other pull request; to publish it before the next snapshot is promoted, Ryan runs that workflow with `commit` set to the hotfix commit.

## Rust builds

- Set `CARGO_PROFILE_DEV_DEBUG=0` on every cargo command. A command without it builds a second copy of every crate into `target/`. A panic still names its file and line.
- Before a worktree's first build, check the free disk space and choose once. With 15 GB free, leave incremental builds on: after a one-line edit, `plxd`'s unit tests rebuild in about 18 seconds with them and 109 without (PLX-1821, on a CI runner), but `target/` grows to about 7 GB instead of 1.6. With less free, set `CARGO_INCREMENTAL=0`. To switch later, delete `target/` first.
- Each worktree keeps its own `target/`, deleted once its work is handed off. A shared or copied one can run another branch's code.

## CI/CD

The GitHub Actions workflow `ci.yml` runs on every PR, and only on PRs, since `develop` takes changes only through PRs that passed it: when the PR changes Rust or its inputs, lint, type-check, and test `plxd` on macOS, Linux, and Windows (macOS's clippy runs on Linux) and check `plxd attach` over ssh, and on Linux run it through Parallax Relay under `wrangler dev`; type-check the relay's Worker and run its tests in Miniflare; lint, type-check, test, build, and launch the app, and type-check and test the `plx` package ([0091](docs/decisions/0091-connect-over-relay.md)), on the same three OSes; type-check and unit-test the mobile app (`apps/mobile`) on Linux and, when the PR changes it, test it on an Android emulator there; when the PR changes Rust or `packages/relay-tls`, build the browser's TLS module for WebAssembly, fail it past 200 KB gzipped, and run its `RelayTls` wrapper against the Linux `plxd` through a WebSocket ([0108](docs/decisions/0108-hosted-browser-client-guest-links.md)); when the PR changes the renderer, that module, plxd, or `web/`, build the hosted browser client for production and staging, run the staging build in Chromium under its CSP against the Linux `plxd`, and test its Worker's config, headers, and manifests; run the app's end-to-end tests on macOS, Linux, and Windows against a fake-backend `plxd` built for each; run 30 fake-backend threads through the Linux `plxd`, with unfiltered, filtered, and orchestration subscriptions, and fail when a daemon number falls outside `scripts/bench/budgets.json`; lint the workflow. The `ci` job needs every other job and passes when each succeeded or was skipped, except that a job that uses the fake-backend `plxd` must have run when the PR needs it, and a red `ci` check blocks merge. PR runs restore the Rust caches, the mobile app's pnpm store and Metro cache, the Android build's Gradle and C++ caches, and the Whistle voice model but don't save them, since a PR can't read another PR's caches, and a PR that changes neither what the fake-backend `plxd` is built from nor the `plxd` jobs uses the one saved from `develop` instead of building it (`scripts/ci/plxd-key`). In the same way, a PR that changes nothing native in the mobile app tests `develop`'s Android build (`scripts/ci/android-key`). `rust-cache.yml` saves all of these on each push to the default branch. A second workflow, `release.yml`, builds the installer and its update metadata for macOS arm64, Windows x64 and arm64, and Linux x64 and arm64 on their own runners (no tests or lint; the PR already passed them), signing and verifying the macOS app (Windows and Linux stay unsigned) and reusing the Whistle model `rust-cache.yml` saved and, when there is one of the same source, the release `plxd` that `release-plxd.yml` built. It does not run on push. A schedule checks the default branch every half hour and publishes a nightly prerelease, `v<YYMM.1DDHH.1MMSS>-nightly`, only when that branch has commits since the last nightly and the last nightly is at least six hours old. A manual run promotes the latest nightly's commit to a standard release of the same timestamp, marked Latest, or publishes a nightly immediately, or, with `channel=dev`, publishes the run's branch as Parallax (Dev) to the private repo `ryan-stoffel/parallax-dev` ([0103](docs/decisions/0103-dev-app.md)). A `web` job builds the hosted client once per release, and `publish-web` attaches it with a manifest of every file's SHA-256 (0108). `plan` creates the draft, each build attaches its installer and the updater's `.yml`, zip, and blockmap files as soon as it's done and publishes it, so the first one done makes it visible. Each later job waits only for the builds whose files it reads (PLX-1879): `windows-update` joins the Windows metadata, `notarize` notarizes the published dmg, and for a nightly `aur` points the AUR's `parallax-nightly-bin` at its AppImages. When every file is up, `finish` adds `SHA256SUMS`, which lists the hosted client's files too ([0051](docs/decisions/0051-promote-a-nightly.md), [0028](docs/decisions/0028-release-channels.md), [0029](docs/decisions/0029-app-packaging.md), [0030](docs/decisions/0030-release-versions.md)). A failed build leaves only its own OS out. `workflow_dispatch` with `dry-run` builds, signs, and notarizes on any branch and never publishes. It is the only workflow with `contents: write`. `release-plxd.yml` builds the release `plxd` ahead of it, on each push to `develop` and by hand for a PR about to merge, with no secrets and read-only access, and a release takes a `plxd` only from that workflow's runs on `develop` ([0114](docs/decisions/0114-release-plxd-ahead.md)). Its `check` job fails when a release would have to compile `plxd` anyway. A third workflow, `relay-probe.yml`, runs `scripts/bench/relay-probe.mjs` against the deployed relay every three hours and, called by `release.yml`, on each new nightly with that nightly's `plxd`, and `release.yml`'s `report` job adds that result to the nightly's notes. Its numbers stay in the job summary, a 90-day artifact, and those notes. Until the test account's secrets exist (PLX-1385), it says the signed-in part was skipped and runs the rest. A manual run picks the relay to test with `relay`, production or staging, keeps each connect's stage times, and times as many connects as `connects` says. No workflow deploys the relay: agents deploy only its staging Worker, `parallax-relay-staging`, and only with `pnpm deploy:staging` in `relay/`, and production deploys are Ryan's, by hand ([0068](docs/decisions/0068-relay.md), PLX-1495). The same holds for `site/`, the Worker that serves `parallax.codes`: no workflow deploys it, agents deploy only its staging Worker, `parallax-site-staging`, and only with `pnpm deploy:staging` in `site/`, and production deploys are Ryan's, by hand (PLX-1648). The same holds for `web/`, the hosted client's Worker `parallax-web` at `app.parallax.codes`: no workflow deploys it, agents deploy only its staging Worker, `parallax-web-staging`, and only with `pnpm deploy:staging` in `web/`, and only Ryan deploys its production, by hand, from a release's files (PLX-1621).

## Order of work

1. CI/CD, as `chore/` issues, before any product code.
2. Milestones in order, M0 through M7. Within a milestone, run independent issues in parallel.
