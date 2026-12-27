---
title: HTML pages in a thread
description: How agents show charts, tables, diagrams, and mockups inside the conversation, and what such a page can do.
sources: [daemon/src/mcp/html.rs, apps/desktop/src/renderer/HtmlRender.tsx, apps/desktop/src/main/hosts.ts]
---

An agent can answer with a page instead of text: a chart, a sortable table, a diagram, a mockup, or a small tool with buttons. The page shows inside the conversation, above the agent's reply.

## Ask for it

```text
Show me the bundle size of the last ten releases as a chart.
```

```text
Mock up two versions of the settings page next to each other.
```

If you want a file that you can keep or send, ask for an HTML file instead. The agent then [presents it as a file](/docs/agent-tools/files), which you can open in the side panel and download.

## How it behaves

- It takes the app's colors and fonts, and changes with them when you switch theme.
- It's as wide as the conversation, and as high as its content. An agent can set a lower height, and the rest then scrolls.
- Links open in your computer's default browser, not in the page.
- Scripts run, so buttons and sorting work.
- A form can't send its data to a web site by itself. A script in the page can, to any `https` address, so don't type anything private into a page you don't trust.

## What a page can and can't reach

| | |
| --- | --- |
| Scripts, styles, pictures, and data from the web | Only `https` addresses, in both directions. The site can see the request and whatever the page sends with it |
| Pictures from the computer | The agent's copy is built into the page when it's shown |
| Other files on the computer | Not reachable |
| The app, your other threads, your sign-ins | Not reachable. The page runs in a frame that is cut off from the app |

## Checking before showing

Agents are told to look at a page before they show it. They get a screenshot, the height, and the console messages, in light or dark. This uses the same browser as [Browser](/docs/agent-tools/browser), so it works on macOS and Linux only. On Windows an agent can show a page but can't check it first.

## Permission

Neither checking nor showing a page asks you.

## Limits

| Limit | Value |
| --- | --- |
| Size of the page | 512,000 bytes, or 5 MiB with its pictures built in |
| Title | 200 characters |
| Height an agent can set | 80 to 2,000 pixels |
| Width when checking | 240 to 1,600 pixels. 728 if the agent doesn't say |
