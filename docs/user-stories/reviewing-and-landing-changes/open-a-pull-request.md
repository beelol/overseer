# As the owner, I open a GitHub pull request for an agent's work, using my own Git and GitHub sign-in.

**Steps:**
1. Click Open PR in the agent's chat. Check the files and the message, and confirm.

**Expected:**
- Open PR shows only for an agent with changes, in a repository on GitHub. Without a remote, I get Merge into main and Publish to GitHub instead.
- Overseer commits, pushes and opens the pull request with no attribution line, then says "Pull request #42 is open". Opening again reuses it. (Undecided: current behaviour)
- If the GitHub tool is missing or signed out, one plain sentence says what to run, and nothing is pushed.

**Covered by:** Covered. `test/ui/scenario-pr.js` (a stand-in GitHub tool and a local repository stand in for GitHub); `test/ui/scenario-standalone-open-pr-work.js`; `test/ui/scenario-review-merge.js`.
