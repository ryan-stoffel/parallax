---
title: Link providers across computers
description: Keep the same list of providers on every computer.
sources: [apps/desktop/src/renderer/linkedProviders.ts, apps/desktop/src/renderer/Settings.tsx, docs/decisions/0096-linked-providers.md]
---

Each computer has its own list of providers. If you want the same list everywhere, link them. The switch shows when you have more than one computer.

## Turn it on

1. Open **Settings > Providers**.
2. Pick the computer whose list you want everywhere.
3. Turn on **Link providers across computers**.

At least one provider on that computer must be able to run. The other computers follow at once, or when they next connect.

## What's kept the same

| Copied | Not copied |
| --- | --- |
| Names, and which ones are on | Sign-ins |
| Arguments | API keys and other secrets |
| Variables that aren't secret | The path of a program |
| Custom models | The home folder a computer already uses |
| | Hubs |

So you still install programs, sign in, and add keys on each computer. Until you do, a provider shows in the list there but not in the model menu.

A provider that a computer has and the list doesn't is turned off there, not removed.

## While it's on

A change you make on one computer goes to the others. Removing a provider removes it, with its secrets, from all of them.

The link belongs to this app. If you use Parallax on two computers and link a different list in each, they keep changing each other's. Link in one of them only.

Turning it off leaves each computer's list as it is.
