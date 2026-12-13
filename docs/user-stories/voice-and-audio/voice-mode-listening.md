# As the owner, I turn on Voice Mode and see clearly that it hears me.

**Steps:**
1. Click the microphone beside Send in Overseer's chat. Speak. Click it again. (Undecided: current behaviour)

**Expected:**
- The chat becomes the voice view, with the Overseer mark in the centre and the same cards below. The status bar says Listening.
- The mark moves with my voice, never with typing or noise. Muted shows a mute sign.
- Turning it off returns to the chat, and nothing else opens.

**Covered by:** Covered. `test/ui/scenario-voice-turn-on.js`; `test/ui/scenario-one-view.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-overseer-face.js`; `daemon/tests/voice.rs`.
