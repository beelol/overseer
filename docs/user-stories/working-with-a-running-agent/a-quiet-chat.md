# As the owner, I read an agent's chat without error noise.

**Steps:**
1. Stop a turn halfway. Let another turn fail. Let the tool shorten its conversation (compact it).

**Expected:**
- A stopped turn reads "Stopped", with no empty error card.
- A failed turn shows its reason once.
- A compaction shows one "Conversation compacted" card with only what the tool reported. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-endings.js`; `test/ui/scenario-standalone-compaction-notice.js` (Claude Code and Codex).
