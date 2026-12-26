# 0114: The `plxd` a release ships is built ahead of it

- Status: accepted; supersedes how [0029](0029-app-packaging.md) caches the release `plxd`
- Date: 2026-12-25
- Issue: PLX-1880

## Context

Compiling the release `plxd` took 13 of the Mac build's 18 minutes and 14 on Windows x64. `release.yml` kept it in GitHub's cache, but that cache is over its 10 GB, and GitHub dropped the copies after as little as 7 hours. In 30 days it was built 66 times for 9 versions on 5 targets, and no release found all five.

Ryan approved shipping a `plxd` compiled just before the merge. That moves the compile out of the release, so what a release may ship needs a rule of its own. What it ships is signed and goes to everyone. Anyone can open a pull request from a fork, and its CI run can upload an artifact with any name.

## Decision

- **One workflow builds them.** `release-plxd.yml` builds the release `plxd` for 0029's five targets, on the same runners and with the same script (`scripts/ci/build-plxd`) `release.yml` uses when it has to compile. Each is a run artifact kept for 90 days, which doesn't count toward the cache's quota. It runs on every push to `develop`, and by hand for a pull request that is about to merge, and builds only the targets with no build of that source.
- **A pull request is built as `develop` will be once it merges.** The run merges it into `develop`'s tip itself, with `git merge-tree`, which runs nothing. GitHub's own test merge can be many commits behind. Over 45 merges, the source built this way was each time the one that landed. If `develop` changes `plxd` in between, the push builds the rest.
- **The key is git's id for the source:** a tree of only the files `plxd` is built from, the scripts that build it, and `release-plxd.yml`, which names the runners. git's ids are the same on every OS. The build gets those files and no others, so one the key misses fails that build, instead of leaving an old `plxd` in place. `plxd-key` keeps one list for this and for CI's test `plxd`, and CI checks the list against Cargo's own. The runner image's weekly version isn't in the key.
- **What a release accepts.** `scripts/ci/saved-plxd` takes a build only when all of this holds, and `release.yml` compiles `plxd` itself otherwise:
  - The run is of `release-plxd.yml`, started by a push or by hand. A pull request's run isn't, whatever its files say.
  - The run is on `develop`, in this repository, and its commit is in `develop`'s history. So it ran `develop`'s own copy of the workflow. The history matters because GitHub names a tag's run as it names a branch's.
  - A job of the run named for this target and this key passed. GitHub records that name before any of the source's code runs. That code can upload any file to its own run, but can't rename a job, so it can't pass its work off as another source's.
  - The file's SHA-256 is GitHub's digest of the artifact.
- **A release build gives this five minutes, and then compiles.** GitHub can accept a request and never answer, and `gh` would wait forever.
- **`release-plxd.yml` checks its own builds.** A release that can't use a saved `plxd` only takes longer, so if GitHub changed something `saved-plxd` reads, releases would go back to compiling and nobody would be told. So the workflow's last job gets each `plxd` as a release does, and fails when one is missing or refused. The release's own warning gives the reason too.
- **The pull request's code can't reach past its own build.** `release-plxd.yml` has no secrets and read-only access, and the jobs that run that code have no access at all. It never builds a pull request from a fork. A run on `develop` may write the caches that `develop`, every pull request, and every release restore, even without a cache step, because any code in a job can use the job's cache token. So the workflow sets `cache-mode: none`, which GitHub enforces in the token.
- **A release waits for a build that is running** instead of starting a second one. `release.yml`'s `plan` asks which targets are being built from this source, and those build jobs join the running build's concurrency group. GitHub holds them back with no runner until it ends. If it failed, the release compiles. Two releases that wait for the same build package it one after the other.
- **One run at a time for `develop`, and one for pull requests.** Merges come in rows: on 2026-12-25, 17 of them changed `plxd` in 2.5 hours. Building each at once would have taken up to 8 macOS runners, and there are 5. So a run waits for the one before it, and a newer run replaces the one that waits. Replaying 46 days of merges, this never used more than 2, and each nightly found or waited for its build as it would have without the limit. A release doesn't wait for a run that is itself waiting: compiling is quicker.
- **Every channel does the same.** A stable release promotes a nightly's commit ([0051](0051-promote-a-nightly.md)), so it has that nightly's key and ships the same `plxd`. A dev build or a dry run finds one when its branch's `plxd` source is one that was built, and compiles otherwise.
- **Signing stays in `release.yml`.** The saved macOS binary has no Developer ID signature, and the step that signs no longer compiles, so no crate's build script runs in the step with the certificate.
- **No caches for compiling.** `release.yml`'s builds no longer cache `plxd`, the Rust toolchain, or dependencies. For a release that has to compile, the last two saved about 70 seconds of 14 minutes on macOS, needed about 2 GB, and had been dropped anyway. The Whistle model still matters to every build. pnpm's store no longer does: getting it back took macOS and Windows longer than downloading the packages (PLX-1881).

## Considered

- **GitHub's build attestations.** Signing one needs write access and an identity token in the job that runs the pull request's code, which is the job to keep them from. The job's name gives the same link from a run to a source.
- **Trusting the artifact's name, or only the run's branch.** Either one lets a pull request choose what a release ships.

## Consequences

- With all five saved, a release takes about 5 minutes instead of 22: a dry run took 4.6, and uploading to a release takes a little longer. When a merge changes `plxd`, the next release has to find that merge's build, wait for it, or compile. Of the 14 releases in the 30 days to 2026-12-25, 10 or 11 would have found all five with the pushes alone. The others started within 30 seconds of the merge they ship, and only a build started before that merge makes those faster.
- More is compiled, but nobody waits for it. In the 30 days to 2026-12-25 this would have built all five targets 26 times: about 400 macOS minutes, against about 200 the releases spent on it, and about 1,460 on Linux and Windows, against about 645.
- Changing `build-plxd`, `build-sandbox-tools`, `plxd-key`, or `release-plxd.yml` builds all five again. A pull request that edits one of the last two is built only by the push, since `develop`'s copies run until then.
- `release.yml` runs from `develop`, but its builds run the scripts of the commit being released. A commit from before this record, such as an earlier nightly's that gets promoted, has none of the ones above. Its own `package-app` compiles `plxd`, on macOS in the step that signs, as it did for that nightly. That path can go once a nightly that has them is promoted (PLX-1913).
- Whoever can start `release-plxd.yml` or push to `develop` decides nothing they couldn't before: a release only ever looks for a build of its own source.
- All of a repository's workflow runs share its concurrency groups, a fork's pull request's included. So one that edits a workflow could hold back or cancel a release that waits, as it already could through `release-nightly`. It can't change what ships.
