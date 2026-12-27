---
title: Accessibility
description: Contrast, text size, focus outlines, motion, and colors of changes.
sources: [apps/desktop/src/renderer/settings/AccessibilitySettings.tsx, apps/desktop/src/renderer/appearance.ts]
---

Open **Settings > Accessibility**. These settings stay on this computer.

## Vision

| Setting | Default | What it does |
| --- | --- | --- |
| **Contrast** | **System** | **More** makes text and borders stronger. **System** follows your operating system's setting. |
| **Interface text size** | **Default**, 13 px | **Small** is 12 px, **Large** 15 px, and **Larger** 17 px. For other sizes, use [Appearance](/docs/settings/appearance#text). |
| **Focus rings** | Off | Draws a thicker outline around what has keyboard focus. A normal outline shows either way. |
| **Underline links** | Off | Underlines links, so color isn't all that marks them |

## Motion

**Reduce motion** stops animations. It's also on whenever your operating system asks for less motion.

## Diffs

**Diff colors** picks the two colors for added and removed lines:

| Choice | Made for |
| --- | --- |
| **Red & green** | The default |
| **Blue & orange** | Red-green color blindness. It also changes the colors of work that's done or failed. |
| **Teal & pink** | Most kinds of color blindness |
| **Custom** | Your own two colors |

**Line tint** sets how strongly a changed line's background shows its color: **Subtle**, **Standard**, the default, or **Strong**.

## Use Parallax with the keyboard

Every command has a place in the command menu. [Keyboard shortcuts](/docs/threads/shortcuts) lists the keys, and you can change them in [Keybindings](/docs/settings/keybindings).
