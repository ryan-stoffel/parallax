---
title: Contribute
description: How to report a bug, suggest a feature or send a change to Parallax.
sources: [CONTRIBUTING.md, SECURITY.md, CODE_OF_CONDUCT.md]
---

Parallax is open source, and changes are welcome. Review time is limited, so opening a pull request doesn't mean it will be reviewed or merged. Following these steps makes it more likely. The full version is [CONTRIBUTING.md](https://github.com/ryan-stoffel/parallax/blob/develop/CONTRIBUTING.md).

| You want to | Go to |
| --- | --- |
| Report a bug | [Issues](https://github.com/ryan-stoffel/parallax/issues). See [Report a bug](/docs/help/report) |
| Ask a question | [Q&A](https://github.com/ryan-stoffel/parallax/discussions/categories/q-a) |
| Suggest a feature | [Ideas](https://github.com/ryan-stoffel/parallax/discussions/categories/ideas) |
| Report a security problem | [A private report](/docs/security/report) |

## Before you write code

- A new feature, or a change to how Parallax behaves, needs an Ideas discussion where the maintainer agreed to the direction first. Link it in your pull request.
- A larger bug fix should link an issue that says what fails and what you expected.
- A small fix for an obvious bug needs neither. Explain it in the pull request.

## Send a pull request

1. Fork the repository, and make a branch from `develop`.
2. Change one thing, with its tests and docs. Leave unrelated cleanup out.
3. [Run the checks](/docs/reference/build#run-the-checks).
4. Open the pull request against `develop`, and fill in the template. Delete its `Linear:` line.
5. Write the title as a [Conventional Commit](https://www.conventionalcommits.org/) in plain words, such as `fix: new threads no longer spike CPU`.
6. Say how you reproduced the problem, how you checked the fix, and what you saw. For a change to the interface, add screenshots from before and after.
7. If an agent wrote the code, end with its model and the program it ran in.

The automatic checks start once a maintainer approves them. Only a maintainer can merge. A merged change is in the next nightly.

Your contribution is licensed under Apache-2.0, like the rest of the project.
