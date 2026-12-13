# As the owner, I open Overseer for the first time and see Overseer's own window, not an editor.

**Steps:**
1. Open Overseer.app with a brand-new profile.

**Expected:**
- The theme is Overseer Dark. There is no activity bar, tab strip, breadcrumbs, bottom panel or editor chat.
- The left side shows only the agents list (Hierarchy) and Accounts.
- With no agent yet, the centre shows an empty state and Overseer chat stays on the right.
- At 1440×900, an agent waiting for permission still shows whole labels and is listed under Needs you as "Approve". (Undecided: current behaviour)

**Covered by:** Partly — the test checks Overseer chat at full width with no agent, which AC-305 rules out; the empty centre is not checked. `test/ui/scenario-standalone-identity.js` (empty profile: theme, no editor parts, only Hierarchy and Accounts); `test/ui/scenario-first-launch-width.js` (shipped profile at 1440×900 and narrower).
