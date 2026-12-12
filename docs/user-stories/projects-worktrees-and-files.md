# Projects, worktrees and files

8 stories: 5 Covered, 3 Partly.

### An agent gets its own worktree, or works in my checkout
**As the owner, I** start an agent in its own worktree, or in my own folder.
**Steps:**
1. In New Agent, leave Worktree ticked (the default) and start an agent.
2. Start another with Worktree unticked.
**Expected:**
- The ticked agent works in its own copy. Files listed in `.worktreeinclude` are copied in, and the repository's setup command runs first, shown in Chat and Audit.
- A failing setup holds the agent with Continue without it, Run it again and Stop the agent.
- The unticked agent edits my folder directly, and New Agent remembers that choice for the repository.
- My own uncommitted work there is kept.

**Covered by:** Covered. `test/ui/scenario-worktree-setup.js`; `daemon/tests/worktree_setup.rs`; `daemon/tests/protocol.rs::ac22_current_checkout_preserves_preexisting_work`.

### A new worktree starts from the latest main
**As the owner, I** expect a new worktree to start from the remote's latest main, without my own branches moving.
**Steps:**
1. Start a worktree agent where the remote's main is ahead of mine.
**Expected:**
- The worktree starts at the remote's latest commit, and my branches don't move.
- Offline or with no remote, it starts from my local branch and the chat says so.

**Covered by:** Partly — checked only in the daemon; no app test checks the note in the chat. `daemon/tests/worktree_base.rs`.

### A project is the repository
**As the owner, I** see each repository once in the list, with all its agents, even ones in its worktrees.
**Steps:**
1. Start an agent in a repository. Open a Claude Code session from one of its worktrees. Start an agent inside that worktree.
**Expected:**
- The list shows one project named after the repository, with all three agents.

**Covered by:** Covered. `test/ui/scenario-worktree-session-project.js`; `daemon/tests/find_repos.rs`.

### Agents' folders are trusted without questions
**As the owner, I** am asked at most once per repository whether to trust it, and never about an agent's worktree.
**Steps:**
1. Start an agent in a repository the app has never opened, then a second one there.
2. Open an unrelated folder by hand.
**Expected:**
- The one question names the repository, not the worktree. The second agent causes none.
- A folder opened by hand still opens in Restricted Mode.

**Covered by:** Covered. `test/ui/scenario-agent-folder-trust.js`.

### Find a file (⌘T)
**As the owner, I** press ⌘T to find a file in the agent I'm viewing, or in every agent.
**Steps:**
1. In an agent's Code or Diffs, press ⌘T, type part of a name and press Enter.
2. Press ⌘T in Overseer's chat, type a name, and pick which agent's copy to open.
**Expected:**
- In an agent, ⌘T searches only its worktree, and the file opens in its Code.
- Elsewhere, ⌘T searches every agent. A file several agents have is one row that names them.
- No plain editor opens, and the three pieces stay put.

**Covered by:** Covered. `test/ui/scenario-standalone-find-files.js` (real ⌘T and typing).

### An agent whose folder was deleted
**As the owner, I** open an agent whose worktree I deleted and see its history, with a way to remove it.
**Steps:**
1. Delete an agent's folder. Click the agent, look at its grid tile, and click Remove agent.
**Expected:**
- Its chat shows its history and "Its folder was deleted", with Remove agent in place of the reply box. No raw error.
- No turn can start for it.
- Remove agent archives it.

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js` (sections 3 and 7); `daemon/tests/deleted_folder.rs`.

### A project whose folder moved or is gone
**As the owner, I** keep my project and its agents when I move or delete a repository's folder.
**Steps:**
1. Move a repository's folder and restart Overseer. Or delete it.
**Expected:**
- A moved folder is found again as the same project, with its agents.
- A missing folder keeps its project, marked as missing.

**Covered by:** Partly — checked only in the daemon; no app test checks what the list shows. `daemon/tests/projects.rs`.

### Ask Overseer to find and add a repository
**As the owner, I** ask Overseer to find a checkout on this Mac by name and add it.
**Steps:**
1. In Overseer's chat, ask it to find "shop-api" and add it.
**Expected:**
- Overseer lists matching checkouts, leaving out copies and its own worktrees.
- The chosen one becomes a project.

**Covered by:** Partly — the daemon's search is checked directly; no app test goes through Overseer's chat. `daemon/tests/find_repos.rs`.
