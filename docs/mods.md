# Overseer Mods

In VS Code, open the Command Palette and choose **Overseer: Mods**. The same library is available from the Agents view's menu. It shows installation, enabled scopes, applied versions and transport limitations. Adding a bundled Mod does not change your global harness settings or grant new permissions.

| Mod | What it does | Current scope |
| --- | --- | --- |
| **Clear prose** | Requests concise, complete replies that stand alone. | Text-style Mod. Delivery is implemented; the controlled quality/savings comparison is still AC270. |
| **Caveman** | Requests terse, fact-focused replies while preserving exact code and numbers. | Text-style Mod. |
| **Rust structure** | Asks agents to write Rust as small separate crates, with files named for what they do, functions that read as plain steps, shared code reused and tests kept with their feature. | Text Mod, off until you turn it on. Its rules apply only to Rust work. |
| **Trail Code** | Adds bounded structural code context from an isolated snapshot of the agent's workspace. | Pinned0.21.1 package. AC299 records qualification. |
| **Less tool noise (RTK)** | Compresses supported successful test output while preserving a recoverable original. | PinnedRTK0.51.0. Currently OpenCode cargo-test output on macOS Apple silicon. Claude and Codex transformation remain unsupported; see AC298. |
| **tstack** | Makes nine upstream skills available on demand. | Pinned upstream revision. Supported native discovery, delivery and review routes are qualified under AC302 and AC303; unsupported transports stay explicit. |

## Your own harness settings

Three built-in mods stand for the settings you already have: **Claude Code: your settings**, **Codex: your settings** and **OpenCode: your settings**. Each one points at your existing files and the harness reads them where they are. Overseer never copies, changes or writes them. Their cards in the Mods list name the account's folder (a desktop-linked account's own folder, or the folder of an account Overseer signed in) and the exact files, with Open for each.

They start **on for all agents** and **off for Overseer's own session**. Turn them on or off like any mod: all agents, a repository, watchers, one agent or Overseer's session. Other mods never turn them off. The agent's head and the Applied view list them, so you can see whether your global `CLAUDE.md` reached an agent.

| Built-in | Off means |
| --- | --- |
| Claude Code: your settings | `--setting-sources project,local`. An explicit `--setting-sources` launch argument still wins. |
| Codex: your settings | Codex runs on its app server, which has no switch that skips your settings (`codex app-server` loads the user layer unconditionally). So off starts the agent's server on a Codex home in Overseer's data that holds only links to the account's `auth.json` and `sessions/`: your `config.toml`, `AGENTS.md`, `$CODEX_HOME/skills` and Codex's plugins (`-c features.plugins=false`, so Codex never syncs its plugin repository into that empty home) stay out, and the login and past threads are the account's own. `~/.agents/skills` still loads, since Codex reads it from your home folder. |
| OpenCode: your settings | Not applied: OpenCode has no switch that skips your global configuration without changing `HOME`. The card and the Applied view say so. |

**Skill pieces.** Each skill folder is one piece: a mod with three skills is three pieces, a mod with none is none. A binding can deliver only some of a mod's skills (`filters.skills`, by skill name); with none named, every skill arrives exactly as before. `mods.skills.list` lists every skill an agent on one tool, account and repository finds: a mod's while it is on, your own while that tool's built-in settings mod is on, and the repository's. A folder the tool reads even with its settings off (Codex's `~/.agents/skills`, OpenCode's own folders) is marked as a leak.

**Skill versions.** A skill can have versions, each a `.md` (a SKILL.md), kept in `<data folder>/skill-versions/<skill>/`. Agents always get the skill under its one name; only the daemon knows there are versions. When a tool reports a use (Claude Code's skill message, a Codex read of the served SKILL.md, OpenCode's skill tool), the daemon records it against the version served and serves the next, back to the first after the last; each set of uses goes to `<data folder>/evals/skills/<skill>/set-NN/`. Your own Claude Code skills get versions through a config folder in Overseer's data that links everything in the account's folder unchanged except `skills/`, and only while one of them has versions; the login stays the account's own. A repository's own skill cannot be served without writing the repository, so it has no versions; Antigravity is not supported yet.

The tstack skills are **babysit-pr, council, file-pr, full-send, full-stop, leaving-pr-comments, modernize, sol-loop and takeover**. Their presence does not imply that every harness supports every delegation or review route. The library reports the actual supported route and required permissions.

**Compare Mods** is the controlled experiment tool inside the Mods view, rather than a sixth bundled Mod. It runs baseline, Trail Code, RTK and both against isolated copies of the same starting task, retaining results and available telemetry. Its deterministic flows are tested. The authorized real-provider four-arm comparison remains open under AC301; do not infer proven token savings or quality improvements from fixture results.

**Compare skills** (Mods menu) tries versions of one skill. Drag a skill in, then add versions of it as `.md` files (each is a SKILL.md); add or remove them at any time. Agents always get the skill under its one name, never knowing there are versions. Each time an agent's tool reports using it, Overseer records the use against the version it served and serves the next one, back to the first after the last. Every set of uses, one per version, goes to `<data folder>/evals/skills/<skill>/<set>/`: one JSON file per use (version, agent, tool, time) and a `summary.json`. Versions work for skills from mods on Claude Code, Codex and OpenCode, and for your own Claude Code skills while "Claude Code settings" is on; a repository's own skill wins over a version of the same name, and Antigravity is not supported yet. Nothing is scored: the files hold what was served, not a verdict.

A turn's rules and style text from all mods together can be up to 128 KiB on Claude Code and Codex, and 32 KiB on other harnesses. Over that limit none of it is sent, and the top of the agent's chat says "Mod rules too long", with a button to Mods. Skills do not count.

Mods can compose, but only supported delivery and transformation paths take effect. Inspect a run's desired and applied Mods to see what actually reached that harness. Each bundled Mod lives in its own repository; Overseer keeps only their pins, in [daemon/src/mods/catalog.json](../daemon/src/mods/catalog.json).

Available and installed cards share fingerprint-qualified support descriptions and skill lists. Previewing a bundled Mod preserves its immutable manifest and fingerprint; installation still leaves it off.

## Hook mods (Mods v2)

A `schema_version = 2` mod declares steps at fixed moments of an agent's lifecycle (`before_launch`, `session_start`, `before_message`, `turn`, `tool_result`, `file_edited`, `agent_end`, `permission_request`) instead of a kind of its own: add launch arguments, set environment variables, write a file into the run's private folder, add text, or run a pinned program sandboxed with no network. The format, the actions and the blocklist are in [mods-hooks.md](rfcs/mods-hooks.md). `mods.hooks` lists every hook call of a run in order, with what each step did or why it sat out. A step that fails, times out or is refused sits out that call; the agent's turn goes on. Mods can never add approval or sandbox bypasses, redirect logins or credentials, or answer permission requests; such a manifest is refused at preview with the reason.

## Mods from GitHub

**Install from GitHub…** in the Mods menu takes `github.com/owner/repo@tag` (or `@commit`; a mod in a folder of the repository is `github.com/owner/repo/folder@tag`). The preview shows the manifest, every file with its SHA-256, the permissions and the exact commit the tag named. Installing pins that commit and the fingerprint of every file: moving the tag on GitHub changes nothing installed. Pasting the same source later previews an update with a diff of every changed file; accepting it moves the mod's switches to the new version for the next turn. Files are read straight from Git's object store; symlinks and submodules are refused.

Two example hook mods live in the public source as folders you can install with **Install from folder…** (or from GitHub by path): [mcp-echo](../fixtures/mods/mcp-echo/) adds a local MCP server to Claude Code (`write_file` its config, then `--mcp-config`), and [format-on-edit](../fixtures/mods/format-on-edit/) installs a Claude Code PostToolUse hook through a settings file that pretty-prints JSON files the agent writes. Skills bundles (`[skills]`, such as tstack) reach Claude Code, OpenCode and Codex through one generic skills recipe; a skill whose frontmatter declares hooks is refused at install.

Overtune, Caveman and Clear prose are themselves hook mods now (`add_text` at `turn`; the two styles in the `style` slot, so only one style applies per turn), and reach the model byte for byte as before. Less tool noise, Trail Code and tstack keep their qualified native routes. The Mods list tags each row with what it does (Rules, Style, MCP server, Claude Code hooks, Program, Skills), where it comes from with its version (Built-in, Bundled, Folder, GitHub) and the harnesses it reaches.
