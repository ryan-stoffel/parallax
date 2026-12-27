---
title: Simulators and emulators
description: How agents run apps in the iOS Simulator and the Android Emulator, and how you watch and use the same device.
sources: [daemon/src/mcp/device.rs, daemon/src/devices.rs, daemon/src/backend/node_sdk.rs, apps/desktop/src/renderer/DevicePanel.tsx, apps/desktop/src/renderer/settings/DeviceSettings.tsx]
---

An agent that works on a phone app can run it in the iOS Simulator or the Android Emulator, see the screen, and drive it. You see the same device in the **Device** view of the side panel, and can touch it there.

## What you need

On the computer the thread runs on:

| For | You need |
| --- | --- |
| iPhone and iPad | A Mac with Xcode |
| Android | macOS, Windows, or Linux with the Android SDK, including its Platform-Tools and the Android Emulator. Android Studio installs them |
| Watching in the side panel | Node.js 22.13 or newer, with `npm` |

Parallax looks for the Android SDK where Android Studio puts it, or in `ANDROID_HOME` or `ANDROID_SDK_ROOT`.

**Settings > Devices** shows what each computer has and what is missing. There you can also start and stop devices, and make a new one with **New iOS device** or **New Android device**.

## Set up the view

The agent can use a device without this. You need it to see the live screen.

1. Open the **Device** view in the side panel, and pick a device.
2. Choose **Enable streaming**. Parallax installs Expo's device hub with `npm` into its tools folder on that computer. This happens once.

You can do the same in **Settings > Devices** with **Install**.

## Ask for it

```text
Run the app in the iOS Simulator, sign in with the test account, and show me the home screen.
```

The agent starts the device without a window of its own, installs the app, and opens it. The device shows in the panel.

| | iOS Simulator | Android Emulator |
| --- | --- | --- |
| Install, start, and stop an app | Yes | Yes |
| Open a link in the app | Yes | Yes |
| Take a screenshot | Yes | Yes |
| Tap and type | The commands Parallax gives the agent don't cover this. An agent needs a UI test or another tool in your project | Yes |

## Use the device yourself

In the **Device** view, click to tap, drag to swipe, and type with your keyboard. The buttons under the device are:

| Button | What it does |
| --- | --- |
| **Home**, **App switcher**, **Back**, **Recents** | As on the device. Which ones you see depends on the system |
| **Rotate**, **Fold** | Turns it, or folds a device that folds |
| **Copy screenshot** | Copies the screen as a picture |
| **Turn in 3D** | Turns the drawing of the phone. **Face front** turns it back |
| **All devices** | Goes back to the list |
| **Power off** | Shuts it down |

You and the agent use one device at the same time, and nothing stops you from getting in each other's way. The agent can take a picture of the screen at any time, so don't type anything there that it shouldn't see.

## One device at a time

A computer runs one simulator or emulator, and all threads on it share that one. Several threads can test on it, but they see each other's apps.

- If one is running and an agent asks for another, the agent is told to use the running one, or to ask you to shut it down.
- When an agent shuts a device down, that only happens if no other thread has it open.

> [!WARNING]
> If more than one is running when an agent opens a device, Parallax keeps one and shuts the others down. That includes simulators you started yourself in Xcode or Android Studio.

An Android phone connected to the computer with USB debugging on also shows in the list, as **Physical device**. It doesn't count toward the one. A connected iPhone doesn't show.

> [!WARNING]
> If no simulator or emulator is running, an agent that asks for an Android device can get your connected phone, even if you didn't name it. So can an agent that names no platform, if the computer has only Android devices. It can then see the screen, install apps, and tap and type on it. Unplug the phone, or name the emulator you want.

## Permission

Opening a device, looking at it, and closing it don't ask you. Installing and driving the app are commands (`xcrun simctl` and `adb`), so they follow the thread's [access level](/docs/threads/access).

## Turn it off

There's no switch. **Agents can use devices** in **Settings > Devices** says **Always on**. An agent can't open anything on a computer that has neither Xcode nor the Android SDK.

## Problems

| What you see | What to do |
| --- | --- |
| **iPhone needs a Mac** | iOS Simulators only run on a Mac. Run the thread on one. See [Work across computers](/docs/automation/other-computers) |
| **Get Xcode for iPhone** | Install Xcode on the Mac that runs the thread |
| **Get Android Studio for Android** in the panel, or "Android SDK was not found" in Settings and from the agent | Install Android Studio, or set `ANDROID_HOME` for `plxd` |
| "Platform-Tools are missing" or "Android Emulator is missing" | Install that part in Android Studio's SDK Manager |
| The device doesn't start | Starting may take up to three minutes. After that the agent gets an error. Start it from **Settings > Devices** to see the reason |
| **The stream stopped.** | Choose **Reconnect** |
| The device hub doesn't install | It needs `npm`. Install Node.js 22.13 or newer, then choose **Try again** |
