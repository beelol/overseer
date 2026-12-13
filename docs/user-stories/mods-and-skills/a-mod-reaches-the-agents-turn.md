# As the owner, I turn on a mod and see that the agent's next turn got it.

**Steps:**
1. Turn on a mod and start an agent.
2. Open "Applied to a turn" in Mods, or click the mods line in the agent's chat header.

**Expected:**
- The next turn carries the mod's exact text. Turned off, the next turn is unchanged.
- The Applied view names the exact version and text.
- A tool the mod doesn't support is shown as unsupported.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods_delivery.rs`. Whether a real model follows the mod is only in `daemon/tests/mods_live.rs` (LIVE).
