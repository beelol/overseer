# Settings and themes

3 stories: 1 Covered, 2 Partly.

### Overseer Dark and Overseer Light
**As the owner, I** switch between Overseer Dark and Overseer Light, and every view follows at once.
**Steps:**
1. Switch the theme from Overseer Dark to Overseer Light.
**Expected:**
- Open views change without a reload.
- Icons stay visible, and colours come only from the theme.

**Covered by:** Partly — the tests switch themes by writing the settings file, not with the theme picker. In Light, only the background change is checked. The theme check runs on the editor's default themes, not on Overseer Light. `test/ui/scenario-look.js`; `test/ui/scenario-theme.js`; `test/ui/scenario-storage-unavailable.js`.

### Tools shown by name and a plain icon
**As the owner, I** see Claude Code, Codex and the other tools by name with a plain icon, and no company logos.
**Steps:**
1. Look at agent rows, the composer's agent chip, grid tiles and Accounts.
**Expected:**
- Plain icons only. The app ships only GitHub's logo.

**Covered by:** Covered. `test/ui/scenario-look.js`.

### One Overseer mark everywhere
**As the owner, I** see the same Overseer mark everywhere.
**Steps:**
1. Look at the status bar, the composer's heading, notifications and the Dock.
**Expected:**
- Each uses the Overseer mark, and no other Overseer logo exists.

**Covered by:** Partly — no test checks Overseer.app's own Dock or Finder icon. `test/ui/scenario-brand.js`.
