# As the owner, I install a mod that needs an npm package, and Overseer builds it safely.

**Steps:**
1. Install a mod whose recipe has a build step, and look at its card.

**Expected:**
- Overseer builds it with its own pinned package tool. A tampered package or a serious security warning is refused.
- The card shows what was built.

**Covered by:** Partly — in the app test the mod is installed through the daemon, and only the card's build line is checked. `test/ui/scenario-mods-build.js`; `daemon/tests/mods_build.rs`.
