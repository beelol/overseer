# As the owner, I add another Claude Code or Codex account and sign in without leaving Overseer.

**Steps:**
1. In Accounts, choose Add account and pick Anthropic or OpenAI.
2. Type a label, for example "Work ChatGPT".
3. Press Sign In and finish in the browser (for Codex, by browser or by device code).

**Expected:**
- Add account lists four tools, one line each. A tool that is not installed says "not installed". (Undecided: current behaviour) (Conflict: owner to decide)
- One small window opens, "Sign in to Work ChatGPT · Codex". The main window does not change, and a second sign-in opens no second window. (Undecided: current behaviour)
- The row says "Signing in…", then shows the plan and the shortened email. The window closes by itself. (Undecided: current behaviour)
- Closing the window by hand leaves "Not signed in". A failed sign-in says so plainly, with Try again. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-accounts.js` (adds and signs in a Codex and a Claude account); `test/ui/scenario-standalone-sign-in-window.js` (the window, closing by hand, failure, device code).
