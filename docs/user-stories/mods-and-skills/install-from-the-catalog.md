# As the owner, I preview a mod, see exactly what it adds, and install it after confirming. It stays off until I turn it on.

**Steps:**
1. In Mods, open a catalog mod such as Caveman and click Preview.
2. Click Install after confirmation… and confirm. (Undecided: current behaviour)

**Expected:**
- The preview shows the exact pinned text or files, and installs nothing.
- After installing, the card shows the version and the mod is still off.
- Catalog mods show their GitHub source and pinned commit.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods.rs::install_is_not_enable_and_requires_confirmation`.
