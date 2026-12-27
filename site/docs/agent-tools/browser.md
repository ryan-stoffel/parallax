---
title: Browser
description: How agents open, test, and record web pages, what their browser can reach, and how you watch or take over.
sources: [daemon/src/preview.rs, daemon/src/browser.rs, daemon/src/public_proxy.rs, daemon/src/mcp/preview.rs, daemon/src/mcp/preview/tools.json, apps/desktop/src/renderer/AgentBrowser.tsx]
---

An agent has a browser of its own. It uses it to check the page it's building, to go through a form, or to read a site that needs a real browser. You can watch each tab live in the side panel and take it over.

This is not the browser you use in the side panel. That one is yours, and Parallax gives agents no tool for it. It's described in [Browser](/docs/threads/browser).

## Ask for it

```text
Start the dev server and check the sign-in page in dark mode, on a phone and on a tablet.
```

```text
Reproduce the bug in the cart, and record it.
```

The first time an agent on a computer uses the browser, Parallax downloads a version of Chrome that runs without a window. It's 100 to 120 MB. If that takes longer than 45 seconds, the agent is told to try again in a minute, and the download goes on.

## What an agent can do

| Action | Details |
| --- | --- |
| Open pages | A web address, or a port of a dev server on the same computer |
| Look | A screenshot, the page as text, its buttons and fields, its console messages, and its network requests |
| Act | Click, type, hover, choose from a list, drag, scroll, press keys, and answer the page's dialogs |
| Give files | Fill an upload field with files from the computer |
| Change the size | Any size from 1 to 4,096 pixels a side, or a preset such as an iPhone, a Pixel, or an iPad, upright or sideways |
| Change the colors | Light, dark, or the default |
| Run JavaScript | In the page, with results of up to 64 KB |
| Wait | Until an element, a text, or an address appears. 15 seconds unless the agent asks for more, and at most 60 |
| Record | A video of the tab, which shows in the thread. A recording stops by itself at about 4.5 MB |

A size preset changes the width and height of the page. It's still Chrome, so it doesn't show how Safari on a real iPhone behaves. For that, use the [iOS Simulator](/docs/agent-tools/devices).

## Watch and take over

The agent's tab opens in the side panel. A label on the page says who is driving.

1. Click or type in the page, or choose **Take over**. The label changes to **You're browsing**.
2. Do what you want to do, for example fill in a form with test data.
3. Choose the button that says "Hand back to" and the agent's name.

While you have the tab, the agent can't click or type in it, read the page, or take screenshots. It only sees the page's address and title, and that you have the tab. A recording holds its last picture. The agent can go on in another tab.

After you hand the tab back, the agent sees the page as you left it. When it reads the page, fields for passwords, one-time codes, and payment details only show that they're filled in, but it has other ways to see what's in them.

> [!WARNING]
> Don't type anything in an agent's tab that the agent shouldn't see. That includes signing in with your own account. If the agent has to test something behind a sign-in, give it a test account that holds nothing real. For anything that needs your own account, use [your own browser](/docs/threads/browser) in the side panel. Parallax gives agents no tool that reaches it. An agent with full access can still run any command as you, so use full access only where that's acceptable.

## What the browser can reach

| Address | Reachable |
| --- | --- |
| Public web sites | Yes |
| `localhost` on the thread's computer | Yes, for dev servers |
| Other devices on your network, such as a router or a printer | No |
| The computer's own network address, such as `192.168.1.20` | No. Use `localhost` |
| A public name that points to `localhost` | No |
| Files on disk, with a `file:` address | No. Only `http` and `https` pages open |

If your dev server only answers on a name of your own or on another machine, the agent's browser can't open it.

## Sign-ins and privacy

The browser starts empty. It has none of your cookies, passwords, or extensions.

All agent tabs on a computer share one browser. If an agent signs in to a site with a test account, agents in other threads on that computer are signed in there too, for as long as the browser runs. It stops when its last tab closes, and its cookies are deleted then.

> [!WARNING]
> A page can contain text that tries to give the agent orders. Don't give an agent an account where a wrong click costs money or can't be undone.

## Permission

Parallax doesn't ask before an agent opens a page or clicks, whatever the thread's access level. With some providers, the agent's own program asks. See [What asks you first](/docs/agent-tools#what-asks-you-first). Starting a dev server is a command, so that follows the thread's [access level](/docs/threads/access).

## Limits

| Limit | Value |
| --- | --- |
| Systems | macOS and Linux, on Apple silicon, Arm, and Intel processors. Not on Windows |
| Tabs in one thread | 8 |
| Tabs on one computer | 32 |
| A tab that nobody uses | Closes after 30 minutes |
| Archiving or deleting the thread | Closes its tabs, and deletes the browser's saved screenshots and recordings. A recording that's shown in the conversation stays there when you archive |

Sound is muted, and video calls don't work, since WebRTC is off.

## Problems

| What you see | What to do |
| --- | --- |
| The agent says the browser is being installed | Wait a minute, and tell it to try again |
| The agent says you control the tab | Hand it back |
| **This tab closed.** | It was idle for 30 minutes, or the agent closed it. Ask the agent to open the page again |
| On Linux, the browser doesn't start | Chrome needs a feature of Linux called user namespaces for its sandbox. If the system doesn't allow it, set `PLXD_BROWSER_NO_SANDBOX=1` where `plxd` starts. Pages then run without Chrome's sandbox |
