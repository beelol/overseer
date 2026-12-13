# As the owner, I can hit any editor shortcut by accident and never end up with a page stuck over my agents.

**Steps:**
1. Open each of the editor's own pages, previews, diffs, the terminal, side views and new windows, by menu and by shortcut.

**Expected:**
- Each one opens as a File window tab that closes, does nothing, or asks a question that Escape closes.
- Nothing stays in the main window, no extra window opens, and the pieces keep their order and widths.
- ⇧⌘E never replaces the agents list.

**Covered by:** Covered. `test/ui/scenario-standalone-nothing-stuck.js` (every route); `test/ui/scenario-standalone-popout.js` (side bar stays Overseer's, terminal as a File window tab).
