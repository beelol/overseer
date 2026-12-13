# As the owner, I run the same task with and without some mods and compare cost, tokens and results. (Conflict: owner to decide)

**Steps:**
1. In the Mods menu choose Compare Mods, fill in the form and start. Open an arm's evidence.

**Expected:**
- Four runs (no mods, each mod, both) on the same commit and prompt. The report shows cost, tokens and errors, and never my private prompt or account. (Undecided: current behaviour)
- Cancelling stays cancelled.

**Covered by:** Partly — the finished comparisons shown in the app are written straight into storage; the one started from the form runs only its first arm before it is cancelled. `test/ui/scenario-mods-compare.js`; `daemon/tests/mods_compare.rs`.
