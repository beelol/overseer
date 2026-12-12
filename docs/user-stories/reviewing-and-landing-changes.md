# Reviewing and landing changes

11 stories: 9 Covered, 2 Partly.

### See what an agent changed
**As the owner, I** open an agent's Diffs and see every file it changed since its task started.
**Steps:**
1. Open an agent and click Diffs.
2. Click Latest run, Entire worktree, then Since task start.
**Expected:**
- Diffs opens on "Since task start" and lists every changed file, including ones the agent committed and new untracked files.
- Latest run shows only the last turn's files. Entire worktree shows the agent's branch against where it started.
- Deleted and renamed files read clearly. An agent with no changes says so.

**Covered by:** Covered. `test/ui/scenario-review-compare.js`; `test/ui/scenario-review-merge.js` (sections 1 and 5); `daemon/tests/review_merge.rs`.

### Accept or reject each change
**As the owner, I** accept or reject each change, or a whole file, in Diffs.
**Steps:**
1. Turn on Hide accepted. Click Reject on one change, Accept on another, and Accept file or Reject file on a file.
**Expected:**
- Reject puts back only that change on disk. Other changes stay.
- Accept writes nothing. It hides the change and lowers "N left to review".
- If the agent writes the same lines during my click, the agent's text is kept.
- ⌘Z and ⇧⌘Z undo and redo. Marks survive a reload.

**Covered by:** Covered. `test/ui/scenario-hunks.js` (worktree and own-checkout agents, races, reload); `test/ui/scenario-review-compare.js`; `test/ui/scenario-review.js`; `test/ui/scenario-review-typing.js` (real keys).

### Hide accepted
**As the owner, I** switch between everything the agent changed and only what I haven't accepted yet.
**Steps:**
1. Turn on Hide accepted, accept some changes, turn it off, and reload.
**Expected:**
- Off (the default) shows every change, read only.
- On hides accepted changes, shows Accept and Reject, and reads "N left to review".
- The choice is kept per worktree after a reload, and in the popped-out Agent view.

**Covered by:** Covered. `test/ui/scenario-review-hide-accepted.js`.

### Edit in the review while the agent works
**As the owner, I** type into an agent's file in Diffs, or in Code's Manual Edit, and save it, without losing my edit when the agent writes the same file.
**Steps:**
1. In Diffs, type into a changed line and click Save your edits (or ⌘S).
2. In Code, use Manual Edit (⌥⌘E), type and press ⌘S.
3. Leave an edit unsaved while the agent writes the same line, then reload.
**Expected:**
- Saving writes my text to that agent's worktree only.
- When the agent writes the same line, both versions are kept and my draft is not overwritten.
- After a reload, the draft is back.
- A file that leads outside the folder through a link can't be edited.

**Covered by:** Covered. `test/ui/scenario-review.js` (the agent's write is a scripted write to disk); `test/ui/scenario-review-typing.js` (real keystrokes); `test/ui/scenario-review-files.js`.

### Follow the agent in the Code tab
**As the owner, I** watch the Code tab open each file the agent edits, at the lines it changed.
**Steps:**
1. Open a working agent and click Code, with Follow on.
**Expected:**
- Code opens each edited file in order, with the changed lines in view, and ends on the last edit.
- Follow follows only the agent I opened.
- A tool that reports only files on disk says so.

**Covered by:** Covered. `test/ui/scenario-follow-fast.js` (12 fast edits); `test/ui/scenario-follow.js`; `test/ui/scenario-review.js`; `test/ui/scenario-follow-attribution.js`.

### Follow pauses when I scroll, and resumes when I ask
**As the owner, I** scroll or pick a file, and Follow stops moving the view until I resume it.
**Steps:**
1. While following, scroll the Code view or pick a file.
2. Reload the app, then click Resume.
**Expected:**
- Follow pauses and keeps my file and place, even after a reload, and shows Resume.
- While paused, the view stays put as the agent keeps editing.
- Resume goes back to the agent's latest edit.

**Covered by:** Partly — no test checks that a paused Code view stays put while the agent keeps editing (the pause is tested after the agent has finished). Diffs staying put is checked. `test/ui/scenario-place.js`; `test/ui/scenario-follow.js`.

### The review stays readable at any width and beside the chat
**As the owner, I** read a review in a narrow or wide window, with the agent's chat beside it.
**Steps:**
1. Resize the window to 900, 1280 and 1600 px in Overseer Dark and Overseer Light.
2. Narrow the agent's chat beside the review to 640, 480 and 360 px.
**Expected:**
- Headers stay on one line, no button covers code, and nothing spills sideways.
- The chat stays readable and its reply box fits.

**Covered by:** Covered. `test/ui/scenario-review-width.js`; `test/ui/scenario-narrow-chat.js`.

### Merge an agent's work into main
**As the owner, I** merge an agent's finished work from its chat or its review.
**Steps:**
1. Click Merge into main in the agent's chat or in Diffs.
2. Read the files, edit the message, choose Squash, Merge commit or Rebase, and confirm.
**Expected:**
- One confirmation lists the files that will land, shows untracked files apart, says Git hooks will run, and proposes a message from the agent's own summary.
- Squash lands one commit with my message. The pre-commit hook runs.
- Afterwards the chat, the list, the grid tile and the review read "Merged into main (abc1234)", and the chat offers Clean up.
- Nothing merges unless I confirm. A target checkout with uncommitted changes is refused.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (sections 2 to 3b); `daemon/tests/review_merge.rs`; `daemon/tests/protocol.rs::ac44_refuses_dirty_target_active_runs_and_current_checkout_tasks`. The refusal is shown in the app only by the LIVE `test/ui/scenario-merge.js`.

### A merge that hits conflicts
**As the owner, I** see a merge stop on conflicts and cancel it safely.
**Steps:**
1. Merge an agent whose change conflicts with main, and confirm. Click Cancel merge.
**Expected:**
- The chat says "Merge stopped: conflicts in a.txt" with Finish merge and Cancel merge. Main is untouched.
- Cancel puts the worktree back exactly as it was.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (section 4); `daemon/tests/review_merge.rs::ac243_cancel_restores_the_pre_merge_worktree_and_open_pr_refuses_mid_merge`. Finishing the merge with the agent's help is checked only in the daemon and the LIVE `test/ui/scenario-merge.js`.

### Open a pull request
**As the owner, I** open a GitHub pull request for an agent's work, using my own Git and GitHub sign-in.
**Steps:**
1. Click Open PR in the agent's chat. Check the files and the message, and confirm.
**Expected:**
- Open PR shows only for an agent with changes, in a repository on GitHub. Without a remote, I get Merge into main and Publish to GitHub instead.
- Overseer commits, pushes and opens the pull request with no attribution line, then says "Pull request #42 is open". Opening again reuses it.
- If the GitHub tool is missing or signed out, one plain sentence says what to run, and nothing is pushed.

**Covered by:** Covered. `test/ui/scenario-pr.js` (a stand-in GitHub tool and a local repository stand in for GitHub); `test/ui/scenario-standalone-open-pr-work.js`; `test/ui/scenario-review-merge.js`.

### Clean up an agent's worktree
**As the owner, I** remove a finished agent's worktree without losing work by accident.
**Steps:**
1. After merging, click Clean up in the agent's chat, or choose Clean Up Worktree….
**Expected:**
- A worktree with a running agent can't be removed.
- Uncommitted work is removed only after I confirm.
- The branch is kept. My own checkout is never removed.

**Covered by:** Partly — no app test clicks Clean up or Clean Up Worktree… for one agent; that is checked only in the daemon. Cleaning up all archived worktrees is checked in the app. `daemon/tests/protocol.rs::ac24_cleanup_reports_and_preserves_until_confirmed`; `test/ui/scenario-history.js`.
