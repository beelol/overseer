# Mods and skills

10 stories: 3 Covered, 7 Partly.

Mods are add-ons that change how agents work, such as extra instructions, tools or skills.

### Open Mods
**As the owner, I** open Mods from the small button beside the Agent grid button.
**Steps:**
1. Click the Mods button. Click it again, then close the window.
**Expected:**
- Mods opens in its own Mac window, and opening it again reuses that window.
- My unsent Overseer chat draft is kept.
- One list, built-in mods included. Each row has a name, a line, where it applies and one switch.

**Covered by:** Covered. `test/ui/scenario-standalone-tool-windows.js`; `test/ui/scenario-mods.js`; `test/ui/scenario-standalone-design-review.js`.

### Install a mod from the catalog
**As the owner, I** preview a mod, see exactly what it adds, and install it after confirming. It stays off until I turn it on.
**Steps:**
1. In Mods, open a catalog mod such as Caveman and click Preview.
2. Click Install after confirmation… and confirm.
**Expected:**
- The preview shows the exact pinned text or files, and installs nothing.
- After installing, the card shows the version and the mod is still off.
- Catalog mods show their GitHub source and pinned commit.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods.rs::install_is_not_enable_and_requires_confirmation`.

### Add a mod from GitHub
**As the owner, I** paste a GitHub address and install that mod, pinned to an exact commit.
**Steps:**
1. In the Mods menu, choose Install from GitHub… and paste `github.com/owner/repo@v1.0.0`. Preview and confirm.
**Expected:**
- The mod is pinned to the commit the tag names, and later upstream changes don't change it.
- Links, submodules and missing versions are refused.

**Covered by:** Partly — no app test uses Install from GitHub…; only the daemon is checked, with a local stand-in for GitHub. `daemon/tests/mods_github.rs`.

### Turn a mod on or off, and choose where it applies
**As the owner, I** switch a mod on for my agents, for Overseer, or for one repository or one agent.
**Steps:**
1. Click a mod's switch. Then open the row and use the switches under "Where it applies".
**Expected:**
- The row switch turns the mod on for all agents, and the row reads "On: All agents".
- Overseer has its own switch, separate from the agents'.
- Turning it off mid-turn changes only the next turn and shows "Pending next turn".
- Two clashing style mods can't both be on, and the app says so.

**Covered by:** Partly — the app offers only the Agents and Overseer switches. The form for one repository or one agent exists in the code (`bindingForm` in `extension/media/mods-panel.js`) but nothing opens it, so those choices are checked only in the daemon. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `daemon/tests/mods_bindings.rs`.

### A mod reaches the agent's turn, and I can see it did
**As the owner, I** turn on a mod and see that the agent's next turn got it.
**Steps:**
1. Turn on a mod and start an agent.
2. Open "Applied to a turn" in Mods, or click the mods line in the agent's chat header.
**Expected:**
- The next turn carries the mod's exact text. Turned off, the next turn is unchanged.
- The Applied view names the exact version and text.
- A tool the mod doesn't support is shown as unsupported.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods_delivery.rs`. Whether a real model follows the mod is only in `daemon/tests/mods_live.rs` (LIVE).

### Each tool's own settings as built-in mods
**As the owner, I** see Claude Code, Codex and OpenCode settings in Mods, and can turn my own tool settings off for agents.
**Steps:**
1. Open "Claude Code settings" in Mods. Turn it off and start an agent. Turn it back on.
**Expected:**
- Each built-in lists the files it reads. It can't be removed and never writes those files.
- With it off, the next agent starts without my own settings.
- The agent's header says "Claude Code settings off".

**Covered by:** Partly — only Claude Code's switch is used and its start checked. Turning off Codex or OpenCode settings is not checked. `test/ui/scenario-builtin-mods.js`; `daemon/tests/mods_builtin.rs`.

### Update a mod
**As the owner, I** see "Update available" when a mod's author pushes a new version, preview it, and accept or leave it.
**Steps:**
1. Open Mods after the author pushed a new commit. Click Preview update, then accept.
**Expected:**
- The card shows "Update available". The preview shows the change.
- Nothing changes until I accept. Accepting moves only that mod's pin.

**Covered by:** Partly — the app test stops at the preview; accepting is checked only in the daemon. `test/ui/scenario-mods-update.js`; `daemon/tests/mods_github.rs`; `daemon/tests/mods_source_updates.rs`.

### Install a mod that needs a build
**As the owner, I** install a mod that needs an npm package, and Overseer builds it safely.
**Steps:**
1. Install a mod whose recipe has a build step, and look at its card.
**Expected:**
- Overseer builds it with its own pinned package tool. A tampered package or a serious security warning is refused.
- The card shows what was built.

**Covered by:** Partly — in the app test the mod is installed through the daemon, and only the card's build line is checked. `test/ui/scenario-mods-build.js`; `daemon/tests/mods_build.rs`.

### Compare mods
**As the owner, I** run the same task with and without some mods and compare cost, tokens and results.
**Steps:**
1. In the Mods menu choose Compare Mods, fill in the form and start. Open an arm's evidence.
**Expected:**
- Four runs (no mods, each mod, both) on the same commit and prompt. The report shows cost, tokens and errors, and never my private prompt or account.
- Cancelling stays cancelled.

**Covered by:** Partly — the finished comparisons shown in the app are written straight into storage; the one started from the form runs only its first arm before it is cancelled. `test/ui/scenario-mods-compare.js`; `daemon/tests/mods_compare.rs`.

### Give agents a skills library
**As the owner, I** install a skills library and turn it on, so my agents get those skills the way each tool expects.
**Steps:**
1. Preview and install a skills library, switch it on, and start an agent.
**Expected:**
- Before installing, the card lists the skills and which tools support them.
- Switched on, the next turn gets the skills natively in Claude Code, Codex and OpenCode, not pasted into the prompt.
- Switched off, the next turn has none.

**Covered by:** Partly — the app test turns the library on and off but starts no agent; delivery to a turn is checked in the daemon. `test/ui/scenario-tstack-library.js`; `test/ui/scenario-mods-compare.js`; `daemon/tests/mod_skills_delivery.rs`.
