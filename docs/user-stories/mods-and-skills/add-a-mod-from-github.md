# As the owner, I paste a GitHub address and install that mod, pinned to an exact commit.

**Steps:**
1. In the Mods menu, choose Install from GitHub… and paste `github.com/owner/repo@v1.0.0`. Preview and confirm. (Undecided: current behaviour)

**Expected:**
- The mod is pinned to the commit the tag names, and later upstream changes don't change it.
- Links, submodules and missing versions are refused.

**Covered by:** Partly — no app test uses Install from GitHub…; only the daemon is checked, with a local stand-in for GitHub. `daemon/tests/mods_github.rs`.
