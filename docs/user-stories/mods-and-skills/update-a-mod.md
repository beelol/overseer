# As the owner, I see "Update available" when a mod's author pushes a new version, preview it, and accept or leave it.

**Steps:**
1. Open Mods after the author pushed a new commit. Click Preview update, then accept.

**Expected:**
- The card shows "Update available". The preview shows the change.
- Nothing changes until I accept. Accepting moves only that mod's pin.

**Covered by:** Partly — the app test stops at the preview; accepting is checked only in the daemon. `test/ui/scenario-mods-update.js`; `daemon/tests/mods_github.rs`; `daemon/tests/mods_source_updates.rs`.
