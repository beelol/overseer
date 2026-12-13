# As the owner, I see Claude Code, Codex and OpenCode settings in Mods, and can turn my own tool settings off for agents.

**Steps:**
1. Open "Claude Code settings" in Mods. Turn it off and start an agent. Turn it back on. (Conflict: owner to decide)

**Expected:**
- Each built-in lists the files it reads. It can't be removed and never writes those files. (Undecided: current behaviour)
- With it off, the next agent starts without my own settings.
- The agent's header says "Claude Code settings off". (Conflict: owner to decide)

**Covered by:** Partly — only Claude Code's switch is used and its start checked. Turning off Codex or OpenCode settings is not checked. `test/ui/scenario-builtin-mods.js`; `daemon/tests/mods_builtin.rs`.
