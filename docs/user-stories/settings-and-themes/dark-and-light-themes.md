# As the owner, I switch between Overseer Dark and Overseer Light, and every view follows at once.

**Steps:**
1. Switch the theme from Overseer Dark to Overseer Light.

**Expected:**
- Open views change without a reload.
- Icons stay visible, and colours come only from the theme.

**Covered by:** Partly — the tests switch themes by writing the settings file, not with the theme picker. In Light, only the background change is checked. The theme check runs on the editor's default themes, not on Overseer Light. `test/ui/scenario-look.js`; `test/ui/scenario-theme.js`; `test/ui/scenario-storage-unavailable.js`.
