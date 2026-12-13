# Overseer user stories

This is the list of what the owner does with Overseer every day. Each story lists the steps the owner takes in the app and what they should see. Under each story, a line says which tests check it.

The standalone Mac app is the only Mac surface. The phone app is included. The terminal app and VS Code are left out.

Each area has its own folder, with one file per story. The table links to each area's list.

## How to read the "Covered by" line

- **Covered**: a test in `scripts/test-all` does the owner's steps and checks the results. It runs in the real app or against a real daemon (Overseer's background program).
- **Partly**: some steps or results are checked and others are not. The line says what is missing.
- **Not covered**: no test does it.
- **Needs the owner/live**: it can only be checked with paid turns, real accounts, a real device or the owner's own eyes or ears.

Some words used in the test notes:

- **Fixture programs.** The app tests run a hidden copy of the app with its own daemon. Scripted stand-ins replace Claude Code, Codex and the other agent programs, so no paid turns are spent. A story about the app's own behaviour counts as Covered with these stand-ins.
- **LIVE tests** spend paid turns on real accounts. `scripts/test-all` runs them only with `--live`.
- **ON SCREEN tests** open menus on the Mac's real screen. They run only when named with `--only=`.
- **Daemon tests** (`daemon/tests/*.rs`) start a real daemon and talk to it the way the app does. They cover what the daemon does, not what the app shows.
- **Helper tests** (`test/unit/*.js`) check small pieces of code. They never count as covering a story.

## Summary

| Area | Stories | Covered | Partly | Not covered | Needs the owner/live |
| --- | --- | --- | --- | --- | --- |
| [First run and the main window](first-run-and-main-window/README.md) | 10 | 7 | 3 | 0 | 0 |
| [Accounts and sign-in](accounts-and-sign-in/README.md) | 9 | 9 | 0 | 0 | 0 |
| [Account groups](account-groups/README.md) | 6 | 4 | 2 | 0 | 0 |
| [Usage limits and Continuity](usage-limits-and-continuity/README.md) | 7 | 5 | 1 | 0 | 1 |
| [Starting agents](starting-agents/README.md) | 10 | 10 | 0 | 0 | 0 |
| [Working with a running agent](working-with-a-running-agent/README.md) | 8 | 8 | 0 | 0 | 0 |
| [Real agent programs](real-agent-programs/README.md) | 4 | 0 | 1 | 0 | 3 |
| [Overseer's chat](overseers-chat/README.md) | 15 | 9 | 6 | 0 | 0 |
| [Overseer watching over agents, and goals](watching-over-agents-and-goals/README.md) | 8 | 0 | 8 | 0 | 0 |
| [The agents list](agents-list/README.md) | 11 | 9 | 2 | 0 | 0 |
| [The Agent grid](agent-grid/README.md) | 6 | 5 | 1 | 0 | 0 |
| [Reviewing and landing changes](reviewing-and-landing-changes/README.md) | 11 | 9 | 2 | 0 | 0 |
| [Projects, worktrees and files](projects-worktrees-and-files/README.md) | 8 | 4 | 4 | 0 | 0 |
| [Mods and skills](mods-and-skills/README.md) | 10 | 3 | 7 | 0 | 0 |
| [Notifications and the menu bar](notifications-and-menu-bar/README.md) | 4 | 1 | 3 | 0 | 0 |
| [Voice and audio](voice-and-audio/README.md) | 6 | 4 | 1 | 0 | 1 |
| [Swarm](swarm/README.md) | 4 | 4 | 0 | 0 | 0 |
| [Phone remote](phone-remote/README.md) | 13 | 0 | 12 | 0 | 1 |
| [Settings and themes](settings-and-themes/README.md) | 3 | 1 | 2 | 0 | 0 |
| [Reliability](reliability/README.md) | 4 | 1 | 3 | 0 | 0 |
| [Updating Overseer](updating-overseer/README.md) | 2 | 1 | 1 | 0 | 0 |
| **Total** | **159** | **94** | **59** | **0** | **6** |

No story has nothing at all behind it. The gaps are stories that are checked only halfway: often the daemon does the work but nothing checks what the app shows, or the reverse.

## The five biggest gaps

Ranked by how much the owner would feel them in daily use.

1. **Real Claude Code, Codex and Antigravity runs are not in the test run.** The normal test run uses scripted stand-ins. Real agents are tested only by LIVE tests, and several of those still describe the retired VS Code window (`scenario-claude-live.js`, `scenario-codex-live.js`). A change in a real program's output can break daily use with every test still passing.
2. **Writing to a working agent is half-checked.** Pressing Enter while an agent works is the normal way to steer it, and no app test presses it; only the daemon is tested. For Codex agents, no test checks that a picked model, effort, pasted image or @-mentioned file reaches Codex. Starting a Codex agent on a picked model or effort, and resuming a Codex session in the app, are not checked either.
3. **What the owner asks Overseer to do is not tested from the chat.** Holds, watches, shared context, conflicts and goals all have thorough daemon tests. The app tests create them behind the scenes and only check how they look. No test asks Overseer in its chat to start an agent on a named program, model or account, and checks the result.
4. **The phone app never talks to a real Mac in the test run.** Each phone screen is tested against a fake Mac, and the Mac side is tested with a stand-in phone. The tests that join the two (`phone/integration`, `phone/e2e`) are run by nothing. The test run also turns phone access on for the local network, while the owner's app uses Tailscale by default.
5. **Notifications and the menu bar are not checked as the owner sees them.** No test shows a real macOS notification or clicks one; a log stands in for the banner. The menu-bar item's real menu is checked only by ON SCREEN tests that the normal run skips.

## Notes on the tests

Things found while reading the tests, worth a look:

- `test/ui/scenario-popout.js` skips itself in the standalone app and still reports a pass.
- `test/ui/scenario-main.js`, `test/ui/scenario-review.js` and `test/ui/scenario-follow.js` need the `opencode` program installed on the Mac. Without it the standalone build turns OpenCode off, and these tests can't do their OpenCode steps.
- `test/standalone/scenario-*.js` are real tests of the app, but `scripts/test-all` does not run them.
- `test/ui/scenario-theme.js` checks the editor's default themes and the bold Overseer theme, not Overseer Dark and Light.
- `test/ui/scenario-phone-access.js` turns phone access on from the status bar and command palette, while the owner uses the "…" menu. The phone list comparison (`phone/model/test/agents-parity.test.ts`) still compares with the old VS Code side bar's code.
- Several tests still describe VS Code but check the standalone app: `scenario-trust.js`, `scenario-scopes.js`, `scenario-audio.js`, `scenario-goals.js`, `scenario-center.js`. The LIVE `scenario-claude-live.js` and `scenario-codex-live.js` may no longer match how Codex runs.
- Some steps are driven by commands or code instead of the visible control (the list's Filter Agents…, Send back from an agent chat window, grid sort and filter). They are counted as covered except the list filter, where most choices are never applied.
