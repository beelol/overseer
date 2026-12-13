# As the owner, I keep my project and its agents when I move or delete a repository's folder.

**Steps:**
1. Move a repository's folder and restart Overseer. Or delete it. (Undecided: current behaviour)

**Expected:**
- A moved folder is found again as the same project, with its agents. (Undecided: current behaviour)
- A missing folder keeps its project, marked as missing. (Undecided: current behaviour)

**Covered by:** Partly — checked only in the daemon; no app test checks what the list shows. `daemon/tests/projects.rs`.
