# As the owner, I press ⌘T to find a file in the agent I'm viewing, or in every agent.

**Steps:**
1. In an agent's Code or Diffs, press ⌘T, type part of a name and press Enter.
2. Press ⌘T in Overseer's chat, type a name, and pick which agent's copy to open.

**Expected:**
- In an agent, ⌘T searches only its worktree, and the file opens in its Code.
- Elsewhere, ⌘T searches every agent. A file several agents have is one row that says how many others have it.
- No plain editor opens, and the three pieces stay put.

**Covered by:** Covered. `test/ui/scenario-standalone-find-files.js` (real ⌘T and typing).
