---
title: Voice input
description: Dictate a message. Speech is turned into text on your own computer.
sources: [apps/desktop/src/renderer/useVoice.ts, apps/desktop/src/renderer/voiceSession.ts, apps/desktop/src/renderer/voiceEngine.ts, apps/desktop/src/renderer/VoicePill.tsx, daemon/src/voice_clean.rs]
---

You can speak a message instead of typing it. A speech model that comes with the app turns your voice into text on your computer. The recording never leaves it.

## Dictate

1. Choose the microphone button in the message box.
2. The first time, allow Parallax to use the microphone.
3. Speak.
4. Choose the check to insert the text. The other button, or <kbd>Escape</kbd>, throws the recording away.

The text goes into the box, where you can change it before you send.

On a Mac you can also hold <kbd>Fn</kbd> while you speak and let go to insert the text. This works while Parallax is in front and no dialog or other text field has the focus.

A recording ends after five minutes, and what you said until then goes in.

> [!NOTE]
> If you leave the window while you record, the recording is thrown away. Choose the check first. Text you already confirmed still goes in.

## Clean up

Speech to text writes down every "um" and spells code as ordinary words. With **Settings > General > Clean up dictation** on, which is the default, a small model tidies the text first: it removes filler words, fixes punctuation, and writes names of files and functions the way code does.

- The text, not the recording, goes to a small model of Claude Code or Codex. It's the provider your message is going to, or if that has no such model, the first other one on the computer that has. Names of files in the thread's folder that sound like what you said can go with it.
- If the model takes longer than 15 seconds, fails, or isn't available, you get the text as it was heard.

Turn the setting off to keep dictation entirely on your computer.

## Problems

- **Allow microphone access in System Settings, then try again.** Your system blocked the microphone. Allow Parallax in its privacy settings.
- **Connect a microphone, then try again.** The computer has none.
- **Hold Fn is unavailable.** Use the microphone button, or restart the app to try the key again.
- **The bundled voice model could not be loaded. Reinstall Parallax.** Part of the app is damaged.
