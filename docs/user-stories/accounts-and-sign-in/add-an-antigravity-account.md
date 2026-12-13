# As the owner, I add another Antigravity account by signing in with Google.

**Steps:**
1. Open the agent menu and choose Add account… under Antigravity. Type a label and press Sign In. (Undecided: current behaviour)
2. Paste the code from Google's page into the sign-in window.

**Expected:**
- Google's page opens in the browser, and "Open the page again" reopens it. (Undecided: current behaviour)
- The sign-in window asks for "Code from Google" in one field. (Undecided: current behaviour)
- After the code, the window closes, and both Antigravity accounts show as signed in and are offered in the agent menu.

**Covered by:** Covered. `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-sign-in-window.js` (the Antigravity step). A real Google sign-in is only in the LIVE `test/ui/scenario-standalone-antigravity-live.js`.
