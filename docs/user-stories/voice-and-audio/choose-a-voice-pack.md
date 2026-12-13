# As the owner, I choose what Audio Mode sounds like: Overseer's tones, the System voice, or a pack from a folder.

**Steps:**
1. Open the Voice pack window. Choose System voice, or add a pack folder, and press Play on a line. (Undecided: current behaviour)

**Expected:**
- Overseer's tones are the default. System voice speaks the lines with the Mac's voice.
- A folder pack shows its own name. A partial pack says which events it covers; the rest use Overseer's tones.
- No folder paths show, and voice packs never appear in Mods. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-standalone-voice-pack.js`; `test/ui/scenario-audio.js`; `daemon/tests/voice_packs.rs`.
