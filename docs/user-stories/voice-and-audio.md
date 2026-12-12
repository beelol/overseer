# Voice and audio

6 stories: 5 Covered, 1 Needs the owner/live.

The voice tests use a simulated listener: the spoken words are typed in by the test, and sounds go to a log.

### Turn on Audio Mode and hear agent cues
**As the owner, I** turn on Audio Mode so I hear when an agent starts, finishes or needs me.
**Steps:**
1. In the agents list's "…" menu, choose Audio Mode… and turn it on.
2. Let agents start, finish and ask for permission.
**Expected:**
- It is off on a new install.
- Each event plays its cue once. Two agents needing me at once make one cue.
- Cues still play with the app closed.

**Covered by:** Covered. `test/ui/scenario-audio.js`; `daemon/tests/audio.rs`.

### Choose a voice pack
**As the owner, I** choose what Audio Mode sounds like: Overseer's tones, the System voice, or a pack from a folder.
**Steps:**
1. Open the Voice pack window. Choose System voice, or add a pack folder, and press Play on a line.
**Expected:**
- Overseer's tones are the default. System voice speaks the lines with the Mac's voice.
- A folder pack shows its own name. A partial pack says which events it covers; the rest use Overseer's tones.
- No folder paths show, and voice packs never appear in Mods.

**Covered by:** Covered. `test/ui/scenario-standalone-voice-pack.js`; `test/ui/scenario-audio.js`; `daemon/tests/voice_packs.rs`.

### Turn on Voice Mode and see that Overseer is listening
**As the owner, I** turn on Voice Mode and see clearly that it hears me.
**Steps:**
1. Click the microphone beside Send in Overseer's chat. Speak. Click it again.
**Expected:**
- The chat becomes the voice view, with the Overseer mark on top and the same cards below. The status bar says Listening.
- The mark moves with my voice, never with typing or noise. Muted shows a mute sign.
- Turning it off returns to the chat, and nothing else opens.

**Covered by:** Covered. `test/ui/scenario-voice-turn-on.js`; `test/ui/scenario-one-view.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-overseer-face.js`; `daemon/tests/voice.rs`.

### Talk to Overseer by voice
**As the owner, I** speak requests: start work, follow an agent, redirect it or stop it.
**Steps:**
1. With Voice Mode on, say "Overseer, someone should write the notes."
2. Say "Follow the notes agent.", "Tell the notes agent to keep it short.", "Stop the notes agent."
**Expected:**
- Each request becomes a card with my words and the exact text the agent got.
- An agent starts, Follow shows it, the redirect waits for the end of its turn, and Stop interrupts it.
- A permission answered by voice can be cancelled for a moment.

**Covered by:** Covered. `test/ui/scenario-zero-friction.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-one-view.js`; `daemon/tests/voice.rs`.

### Pick Overseer's speaking voice
**As the owner, I** choose the Mac voice Overseer speaks with, and whether to filter noise and lower other audio.
**Steps:**
1. In the voice settings, pick a voice and press Preview. Toggle "Filter out noise" and "Lower other audio while Overseer speaks".
**Expected:**
- The best installed voice is picked by default, and the choice is kept.
- With the filter on, desk taps don't move the mark.

**Covered by:** Covered. `test/ui/scenario-voice.js`.

### Voice and cues work by ear, with a real microphone
**As the owner, I** hear the cues and speak to Overseer for real.
**Steps:**
1. Use Audio Mode and Voice Mode with real speakers and a real microphone.
**Expected:**
- The cues sound right, real speech is understood, and Overseer's voice is worth listening to.

**Covered by:** Needs the owner/live. `test/ui/listen-audio.js` (a guided listening session); `daemon/tests/voice_live.rs` (paid, run by hand).
