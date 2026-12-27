---
title: Build and install the phone app
description: How to build the iPhone or Android app from the source, since it isn't in any app store yet.
sources: [apps/mobile/README.md, apps/mobile/package.json, apps/mobile/app.json, apps/mobile/app.config.js, apps/mobile/plugins/withAndroidMinSdk.js, apps/mobile/plugins/extensionTarget.js]
---

There's no store version of the phone app yet, so you build it from the Parallax repository. This takes some experience with Xcode or Android Studio.

## What you need

| For | You need |
| --- | --- |
| Both | Git, and Node.js with Corepack |
| iPhone | A Mac with Xcode, and an Apple developer account to run it on a real phone |
| Android | JDK 17 and the Android SDK. The phone needs Android 10 or later |

The app is for phones only. It has no iPad layout.

## Get the source

```sh
git clone https://github.com/ryan-stoffel/parallax
cd parallax/apps/mobile
corepack pnpm install
```

The phone app uses code from the rest of the repository, so keep the whole checkout.

## iPhone simulator

```sh
corepack pnpm run ios
```

This builds the app and opens it in the simulator.

## Your own iPhone

The project is set up for Parallax's own Apple team. To sign it yourself:

1. In `apps/mobile/app.json`, change `ios.appleTeamId` to your team's id and `ios.bundleIdentifier` to one of your own.
2. If there's already an `ios` folder in `apps/mobile`, for example from the simulator build, it may still have the old values. Make it again. This deletes the folder first, with any change you made in it:

   ```sh
   corepack pnpm exec expo prebuild --clean --platform ios
   ```
3. Connect the phone and run the build with it as the target:

   ```sh
   corepack pnpm run ios --device
   ```

The app has two extensions, for notifications and the widget. They need signing with the same team.

> [!NOTE]
> An iPhone app you sign yourself can't get [notifications while it's closed](/docs/phone-and-browser/notifications#while-the-app-is-closed). They're sent only to Parallax's own app id.

## Android

Set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to the Android SDK, and connect the phone or start an emulator. Then:

```sh
corepack pnpm exec expo run:android
```

This makes the native project, builds the app and installs it.

A release build works on its own, but needs a signing key of yours. The steps are in `apps/mobile/README.md`.

## Keep the command running

Unless you ask for a release build, the commands above make a debug app, on iPhone and on Android. A debug app loads its code from your computer. Leave the command running while you use the app, with the phone able to reach the computer.

## Update it

1. Get the newest source:

   ```sh
   git pull
   corepack pnpm install
   ```
2. The native projects in `ios` and `android` are made from `app.json`, and ones you already have may be out of date. Make them again. This deletes both folders first, with any change you made in them:

   ```sh
   corepack pnpm exec expo prebuild --clean
   ```
3. Build again as above.

The app shows its version in **Settings**, under the info button.

The phone and `plxd` agree on what both understand, so a small difference in version is fine.
