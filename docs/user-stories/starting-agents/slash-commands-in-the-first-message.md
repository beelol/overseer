# As the owner, I type "/" in New Agent's task box to see the agent's own commands.

**Steps:**
1. Pick Claude Code and type "/". Then pick Codex and type "/".

**Expected:**
- Claude Code lists its commands and skills with descriptions.
- Codex lists none and says its "/" commands run only in its own terminal, so the message goes as written. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-slash-menu.js` (last section); `test/ui/scenario-standalone-composer-slash-note.js`.
