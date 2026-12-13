# As the owner, I start an agent in a repository that is not open, without a file dialog.

**Steps:**
1. In New Agent, open the repository chip.
2. Type a path (Tab completes it) and press Enter. Type the task and press Enter. (Undecided: current behaviour)

**Expected:**
- The picker lists recent repositories. A folder that isn't a Git repository is refused in the picker. (Undecided: current behaviour)
- The new repository is added and the agent starts there.
- No folder dialog ever opens.

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`.
