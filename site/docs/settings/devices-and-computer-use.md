---
title: Devices and Computer use
description: Set up simulators and emulators for agents, and let agents operate apps on a Mac.
sources: [apps/desktop/src/renderer/settings/DeviceSettings.tsx, apps/desktop/src/renderer/settings/ComputerSettings.tsx]
---

## Devices

**Settings > Devices** sets up iOS simulators and Android emulators that you and your agents can use. How agents use them is in [Simulators and emulators](/docs/agent-tools/devices).

| Part | What it does |
| --- | --- |
| **Device hub** | The helper that opens devices in the **Device** panel. Choose **Install** if it's missing. |
| **Agents can use devices** | **Always on**. There's no switch. |
| **Local simulators** | Which kinds this computer can run, with a link to get Xcode or Android Studio if one is missing |
| **New iOS device**, **New Android device** | Make a device, where the tools for it are installed |
| **Simulators and emulators** | Your devices, each with **Start** or **Stop** |

iOS simulators need a Mac with Xcode.

## Computer use

**Settings > Computer use** lets agents see and operate apps on a Mac. It needs `plxd` on macOS. Windows and Linux don't have it. How it works is in [Computer use](/docs/agent-tools/computer-use).

macOS must allow two things. Choose **Grant access**, and turn on Parallax's background service in System Settings under Privacy & Security. The page shows the name it has there.

| Permission | What it's for |
| --- | --- |
| **Accessibility** | Reads app windows, and clicks, types, and scrolls in them |
| **Screen Recording** | Takes a picture of the window an agent works in |

A thread asks before it first uses an app. If you choose **Always allow**, the app is listed under **Always allowed**. Choose **Remove** to be asked again.

Parallax refuses some apps whatever you allow: Parallax itself, Keychain Access, Script Editor, Automator, Shortcuts, and widely used terminal apps such as Terminal, iTerm2, and Ghostty. It goes by a fixed list. A terminal that isn't on it, or one inside a code editor, isn't refused, so think before you allow such an app.
