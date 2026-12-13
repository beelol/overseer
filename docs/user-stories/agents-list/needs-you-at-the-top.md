# As the owner, I see the agents waiting for my answer first.

**Steps:**
1. Two agents ask for permission while others work, finish or fail.
2. Look at the top of the list and at the status bar.

**Expected:**
- "Needs you" is the first group, with a plain count (2), listing only agents that wait for me, each with what it asks ("Approve"). (Undecided: current behaviour)
- The status bar shows the same count.
- A program stuck at a prompt such as "Continue? [y/N]" also lands in Needs you.

**Covered by:** Partly — permission requests are checked in the list. A program stuck at a prompt is checked only in the daemon. `test/ui/scenario-sidebar.js`; `test/ui/scenario-review-at-top.js`; `test/ui/scenario-keyboard.js`; `daemon/tests/needs_you_requests.rs::a_prompt_with_no_line_end_needs_you_and_your_reply_goes_on`.
