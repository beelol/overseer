# As the owner, I open Overseer for the first time and see Overseer's own window, not an editor.

**Steps:**
1. Open Overseer.app with a brand-new profile.

**Expected:**
- The theme is Overseer Dark. There is no activity bar, tab strip, breadcrumbs, bottom panel or editor chat.
- The left side shows only the agents list (Hierarchy) and Accounts.
- With no agent yet, Overseer chat fills the window.
- At 1440×900, an agent waiting for permission still shows whole labels and is listed under Needs you as "Approve".

**Covered by:** Covered. `test/ui/scenario-standalone-identity.js` (empty profile: theme, no editor parts, only Hierarchy and Accounts, Overseer chat at full width); `test/ui/scenario-first-launch-width.js` (shipped profile at 1440×900 and narrower).
