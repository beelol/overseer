# Mods as recipes over pinned sources

Status: design and build plan for the builder. It builds on
[Mods v2 hooks](mods-hooks.md) and on AC-329 (every mod is its own pinned GitHub repository, merged
in pull request #648), and it replaces "Packages" in the Mods v2 RFC where the two differ. The
core plan comes first and stands on its own. Scripted mods are a later, separate piece at the end.

## The request

The owner: mods built on someone else's work point to the original repositories instead of copying their code, through a recipe system.
And: "How does Overtune work versus me just manually making rules inside of a mod versus me just
using somebody else's content that's changing? I'd pin it to a commit and make some recipe around
it, but how do we standardize that ... so we don't need to make tons of custom versions of it."

## The model

- A mod is a **recipe** plus **pinned sources**. The recipe is `mod.toml`: steps from a fixed set
  (add text, add skills, write a file, add arguments, set a variable, run a program, check a git
  command) and at most one build, for a mod that must be built before Overseer can use it.
- A **source** is the mod's own repository (`self`), a GitHub repository at an exact commit, or a
  file at a URL with its SHA-256. A step names the file it uses and the source it comes from.
  Overseer reads those files and nothing else.
- Three cases use the one schema:

| Case | Where the recipe lives | Its sources |
|---|---|---|
| Overtune | In `overtune-rules` itself | `self` |
| The owner's own rules (Clear prose, No watermarks) | In the mod's repository, beside its files | `self` |
| Someone else's changing content (Caveman, RTK, Trail Code, tstack) | In a small repository of the owner's that holds only the recipe | The upstream repository or release file, pinned |

- **A recipe is written once.** What changes over time is pins, and pins are data. The recipe names
  the reviewed pin a fresh install starts from. Overseer's own record of the install (the lock)
  moves ahead when the owner accepts an update. A new recipe version is needed only when what the
  mod does changes. That is how one recipe replaces "tons of custom versions".

This is the owner's target model, with four refinements that the audit showed it needs:

1. `self` is read like any other source, file by file. Today Overtune's install copies its whole
   repository.
2. Pins live at two levels, the recipe's and the lock's. Without the lock, every upstream change
   would need a recipe commit.
3. A source says where its newer versions are looked for (`track`), because a commit alone cannot.
4. The build is a named kind whose inputs are pinned by a lockfile, not a free command: a build
   that fetches what it likes while it runs is not pinned.

## What exists today

This describes main at `2f1d9945c`, after pull request #648. Repositories named without an owner,
such as `overtune-rules` and `overseer-mod-caveman`, are the owner's that AC-329 names. They
were private then and are public now.

### The built-in mods

| Mod | How it works today | Copied from others | Under the target |
|---|---|---|---|
| Overtune | The rules repository is the mod. Its `mod.toml` adds `overtune-acknowledgment.md` and then `AGENTS.md` to every turn. The catalog pins a commit of `master`, the daemon installs it at start, and it is on by default. | Nothing. But Overseer reads, stores and fingerprints all 48 files of the repository (packs, skills, notes) to use two, so a commit to any of them shows as an Overtune update. | The same recipe at schema 3. Overseer reads three files. |
| Clear prose | A style step adds `style.md`, the owner's own text, from `overseer-mod-clear-prose`. | Nothing. | Unchanged. |
| No watermarks | The owner's own mod, `overseer-mod-no-watermarks` v1.1.0: a Claude Code settings file, git hook checks and rules text. | Nothing. | Unchanged. |
| Caveman | A style step adds a 1.2 KB `style.md` from `overseer-mod-caveman`. The text was written for Overseer. It carries upstream's name but is not upstream's text. | Nothing, and nothing of upstream's is used either. | A recipe that adds upstream's own rule file, pinned (decision 1). |
| Less tool noise | Schema 1 `[program]`. The 8.5 MB `rtk` binary sits in `overseer-mod-less-tool-noise`. The daemon knows RTK by name: its arguments, checksum and size exception are compiled in. OpenCode only. | RTK's release binary and license. | A recipe that names RTK's release file by URL and checksum. |
| tstack | Schema 1 `[skills]`. Nine skills, a helper script and the license sit in `overseer-mod-tstack`, as upstream has them, each with a hand-written SHA-256 in the manifest. | All of upstream's skills. | A recipe that names upstream's `skills` folder at a commit. |
| Trail Code | Schema 1 `[context]`. The npm package, `package.json`, `package-lock.json` and the license sit in `overseer-mod-trail-code`. `trail.rs` installs its dependencies in a sandbox and queries it before each turn, for this exact release only. | Upstream's package, lockfile and license. | A recipe that names the package file, upstream's lockfile and a build (decision 2). |

### The recipes

Each mod's recipe is its own repository's `mod.toml`. Overseer's repository holds only each mod's
pin in `daemon/src/mods/catalog.json` (the tag, the commit it named when reviewed, the fingerprint
and each file's size and hash), never the recipe text ("mods themselves are not part
of overseer's repo"). `version` is the recipe's own version; what upstream calls its version is
shown from each source's pin.

| Mod | Repository | What its recipe reads |
|---|---|---|
| Overtune | `overseer-mod-overtune` (v9) | Its own `overtune-acknowledgment.md`, then `AGENTS.md` of `overtune-rules` at a pinned commit (`track = "none"`: an update is offered only when the mod repository changes). |
| Clear prose | `overseer-mod-clear-prose` | Its own `style.md`, in the style slot. |
| Rust structure | `overseer-mod-rust-structure` | Its own `rules.md`, added to every turn's system text. |
| No watermarks | `overseer-mod-no-watermarks` | Its own Claude Code settings, git hook checks and rules text. Not in the catalog: installed from GitHub like any mod. |
| Caveman | `overseer-mod-caveman` (v4) | `skills/caveman/SKILL.md` of JuliusBrussee/caveman at the tag v4.2.0, with its `LICENSE` and `NOTICE`, in the style slot. |
| Less tool noise | `overseer-mod-less-tool-noise` | RTK's release archive by URL and checksum; its `rtk` member replaces successful `cargo test` results on OpenCode. |
| tstack | `overseer-mod-tstack` | The `skills` folder and `LICENSE` of t3dotgg/tstack at a pinned commit. |
| Trail Code | `overseer-mod-trail-code` | Node's release by URL and checksum, a pnpm build of the published package from its own lock and audit, and its own small adapter script. |

### What the system lacks

| Question | Today | Needed |
|---|---|---|
| Can a recipe name an external source? | No. `source` in `mod.toml` is a label that nothing fetches. Every file a step uses must sit in the mod's own folder, which is why the third-party files were copied. | `[sources]` in the manifest and a `source` on each step. |
| Can it pin a release file by checksum? | Only a file already inside the mod. `[program]` and `[context]` check a copied file's SHA-256. The release URL and checksum written in RTK's manifest are read by nothing. The fetcher reads Git objects only. | A `url` source that Overseer downloads, checks and unpacks. |
| Can it build in a sandbox? | One build exists, for Trail Code only. `trail.rs` installs the package's locked npm dependencies offline in Swarm's verification sandbox, and only for the exact bundled release. Any other manifest with a build is refused. The hook sandbox cannot build: it may not start processes and allows 10 seconds. | That one build made generic, with its inputs named as sources. |
| Can updates be per source? | No. A mod has one pin (repository, ref, commit) and one fingerprint over every file in its folder. `mods.list` reports when the mod's own ref names a newer commit, and the diff covers the whole folder. | A pin, a check and a diff per source, limited to the files the recipe uses. |

Other gaps the plan closes:

1. The fetcher takes a whole folder: one shallow fetch, every file read, refused above 128 files.
   Upstream Caveman has 1,857 files.
2. A mod may carry one binary of at most 4 MiB, kept as base64 in its database row. The RTK binary
   passes through an exception written for it.
3. Replacing a tool result exists only for schema 1 `[program]`, with two fixed recipes. RTK's
   arguments and its `cargo test` check are compiled into the daemon. Schema 2 `tool_result` steps
   only observe.
4. Skills exist only in schema 1, where the manifest lists every file's SHA-256 by hand.
5. The daemon has code for single mods: `rtk_cargo_test_v1`, `RTK_SHA256` and the
   `RTK_TELEMETRY_DISABLED` variable; `trail_code_v1` and all of `trail.rs`; `REVIEWED_TSTACK`;
   `FLAGSHIP = ["overtune"]`.
6. The third-party copies also sit in Overseer's own tree as test stand-ins
   (`fixtures/mods/catalog/`), which a public release would publish.
7. A mod can make the harness run a command outside the sandbox. A settings file or an MCP
   configuration written by `write_file` names commands that Claude Code runs itself, with the
   agent's reach and whatever `node` or shell the Mac has. The blocklist refuses files that grant
   permissions or set credentials, not the commands in them (decision 4).
8. The hook sandbox copies and hashes its program on every call and caps it at 32 MiB, so it
   cannot hold a runtime such as Node. Trail Code's own path can, with the `node` it finds on the
   Mac, which no manifest pins.

Not in this plan: a registry, signing, Git hosts other than GitHub, zip archives, and a sandbox
off macOS, where program steps keep sitting out.

## Design

### Schema 3

Schema 3 is schema 2 plus `[sources]`, `[build]` and a few step fields. Schema 1 and 2 manifests
keep parsing and are never rewritten. The free-text `source` label is gone, because Overseer shows
the real sources instead.

```toml
schema_version = 3

[sources.upstream]              # a GitHub repository at an exact commit
github = "owner/repo"
commit = "0123456789abcdef0123456789abcdef01234567"   # required: 40 hex digits, never a branch or tag
track = "tags"                  # optional: where newer versions are looked for: a branch name, "tags"
                                # (the newest version tag) or "none". Absent: the default branch.
include = ["LICENSE"]           # optional: files or folders to keep besides those the steps name

[sources.tool]                  # a file at a URL, with its checksum
url = "https://github.com/owner/tool/releases/download/v1.2.3/tool-aarch64-apple-darwin.tar.gz"
sha256 = "<64 hex digits>"      # required
unpack = "tar.gz"               # optional: steps then name a member. Absent: the file itself is used.
platform = "macos-arm64"        # optional: the source exists only on this platform

[[hooks.turn]]
action = "add_text"
source = "upstream"             # absent means the mod's own repository
file = "rules/style.md"
```

1. A source name is 1 to 32 lower-case letters, digits or hyphens. A mod declares at most eight.
   `self` is reserved and never declared. Each source has exactly one kind.
2. A step takes its `file` or `dir` from `source`, or from `self` when it names none. It may name
   only declared sources.
3. **The files a mod uses** are `mod.toml`, every `file` and `dir` its steps and build name, and
   every `include` entry. At schema 3 this holds for `self` too: other files in the repository are
   not read, kept or fingerprinted.
4. `add_skills` (at `before_launch`) hands the skill folders under `dir`, each `<name>/SKILL.md`,
   to the harness through the existing native skills delivery (Claude Code, OpenCode and the Codex
   app server). `only = ["name", ...]` picks some. A file that is executable in Git stays
   executable and is listed at install; the agent can run it only through its own approvals. A
   `SKILL.md` that declares hooks is refused, as today.
5. `run` gains `args` and `env` (the program's own environment, under the same blocklist), and
   `output`, which says what the program's output is for:
   - `output = "result"`, at `tool_result`: what the program prints replaces the result the model
     reads. `stdin = "raw"` gives it the tool's output itself instead of the hook's JSON. `when`
     limits the step to one tool and to commands that a pattern matches whole. Today's safeguards
     are unchanged: the original is kept and recoverable, protected lines survive, and a failed,
     slow, larger or unknown result is left as it was. It works where a harness adapter can
     replace a result, which today is OpenCode.
   - `output = "text"`, at `turn`, `before_message` or `session_start`: the program prints
     `{"text": "..."}`, at most 16 KiB, which joins the turn's text. Output that looks like a
     credential is left out.
6. `interpreter` is `"sh"`, as today, or a program inside a source:
   `{ source = "node", file = "bin/node" }`.
7. Placeholders gain `${source:NAME}`, the read-only folder of that source's files inside the
   installed mod, and `${build}` and `${workspace}` for a mod with a build or the workspace grant.
8. `[build]`, at most one. `kind = "pnpm"` is the one kind (an npm-based mod
   always pins the package and installs a pinned, security-audited version with the most
   efficient installer). The recipe pins the one package by name, version and integrity, every
   dependency through a pnpm lockfile (format 9, registry packages by SHA-512 only: no tarball
   URL, git, directory, link, patch or override), and the lockfile's recorded `pnpm audit
   --json` (`{lock_sha256, pnpm, report}`). The build is refused if the recorded audit is not of
   that lock or reports a high or critical advisory, or if the registry's advisories for the
   exact locked set report one when the build runs (the gate fails closed). Overseer then
   downloads every locked package itself, checks each against its integrity, serves them to pnpm
   from a loopback mirror for `pnpm fetch`, and runs `pnpm install --offline --frozen-lockfile`
   with no network in the sandbox. pnpm is Overseer's own: release 12.24.0, pinned by SHA-256 and
   installed by Overseer into its data folder (`mods/pnpm`, with its own store and cache) the
   first time a build needs it, never one on the computer, never on PATH, with configuration of
   its own only, and removed with its store when the last mod with a build goes. Only the packages
   in `scripts` run their install scripts; any other that has one must be in `skip_scripts`, or
   pnpm (`strictDepBuilds`) refuses the install. The result is kept in mod-owned storage, and
   `${build}` is the installed package's own folder. A turn program may print `{"bypass":
   "<reason>"}` to sit out with that reason.
9. `[permissions] workspace = "snapshot"` gives the mod's programs a private read-only copy of the
   run's workspace at the turn's revision, under Trail Code's rules today: a revision that holds
   credential-like files or symlinks gets no copy, and the step sits out. The grant is shown at
   install. A step that reads the copy may take up to 90 seconds, Trail Code's limit today; every
   other step keeps the 10-second limit.
10. Existing budgets hold: 128 files, 32 KiB per text file and 1 MiB of text per mod. A program
    that a step runs directly is at most 32 MiB. A `url` file is at most 256 MiB.

### The three kinds of source

| Kind | The pin | What Overseer reads | How newer versions are found | What an update shows |
|---|---|---|---|---|
| `self` | The commit the mod is installed at: the catalog's, or the one the pasted tag or branch named | The files the mod uses, from Git objects | The catalog's ref or the pasted one: a branch's tip, or a newer version tag | A line diff of those files, and any change in steps, grants or source pins |
| `github` | `commit` | Only the files the mod uses. The commit's file list is fetched first, then those files. Symlinks and submodules are refused. | `track` | A line diff of the files the mod uses |
| `url` | `sha256` | The one file, over HTTPS from a public host, with no credentials and redirects to HTTPS only. An archive is unpacked with today's checks: plain files only, bounded size, no escaping paths. A single top-level folder is dropped, so members are named from inside it. | For a GitHub release file, a newer release tag with the same file name. Other hosts are not checked; a recipe update moves them. | The old and new tag, size and checksum, and which archive members changed |

Private repositories are read with the Mac's GitHub login, as AC-329 built it, for Git fetches
from github.com only.

### The lock, the fingerprint and storage

- The **lock** is the resolved recipe: every source's pin, and the path, size and SHA-256 of every
  file the mod uses. For Git sources it also keeps each file's Git object id, so an update check
  can compare files without downloading them.

```json
{"lock": 1, "id": "caveman",
 "recipe": {"repo": "github.com/<owner>/overseer-mod-caveman", "ref": "v2.0.0", "commit": "...",
            "files": [{"path": "mod.toml", "sha256": "...", "bytes": 571}]},
 "sources": {"caveman": {"github": "JuliusBrussee/caveman", "commit": "70f4f34e...", "tag": "v4.2.0",
   "files": [{"path": "skills/caveman/SKILL.md", "oid": "...", "sha256": "...", "bytes": 4678}]}}}
```

- The **fingerprint** of a schema 3 mod is the SHA-256 of its lock in canonical form. It changes
  exactly when a byte the mod uses changes, or a pin does. Schema 1 and 2 fingerprints are
  computed as before.
- One format serves three places: Overseer's catalog (what a fresh install must match byte for
  byte), the install record (what is installed now) and an update preview (what accepting would
  install). `overseerd mod-lock <source>` prints it, for `scripts/mod-catalog` and for the owner
  to copy accepted pins back into a recipe.
- Text files are kept in the database row as well, as today, so a text mod survives a damaged
  folder with no network. Downloaded files, unpacked archives and build results live on disk in
  mod-owned storage, never in the database, and are checked against the lock before use.

### Updates, per source

1. Overseer checks each installed mod's sources when the Mods list opens and every six hours, as
   it checks each mod today. A check reads ref lists and file lists only.
2. A source has an update when its newer pin changes a file the mod uses. A new upstream commit
   that touches nothing the mod uses offers nothing.
3. The Mods row names the source: "Caveman: JuliusBrussee/caveman v4.2.0 to v4.3.0, 1 file
   changed".
4. Opening it shows the diff of exactly the files the mod uses, for that source.
5. Accept fetches the files at the new pin, checks them, installs the new lock as a new version
   and moves the mod's unlocked switches to it. The next turn uses it. A mod that runs a program
   or changes a launch needs the exact reviewed fingerprint, as today.
6. Declining changes nothing. No source is followed automatically, the owner's own included.
7. A recipe update is an update of `self` and is shown the same way. For each other source it
   takes the new recipe's pin if the recipe changed that pin, and keeps the accepted pin if not.

### Failure behaviour

| Situation | What happens |
|---|---|
| GitHub or a URL cannot be reached at preview, install or accept | The operation fails with the reason and changes nothing. Installed mods keep working with no network. |
| A source does not serve the pinned bytes: the commit is missing, a checksum differs, a file is a symlink, is too large or trips the blocklist | Refused, naming the source and the file. Nothing is installed. |
| The update check cannot reach a source | It is skipped until the next check and logged. The list shows when each source was last checked. |
| An installed file is missing or changed on disk | Text is restored from the database copy. A downloaded file is fetched again from its pin when the network is there. Until then the steps that need it sit out, with the reason in the Applied view. |
| A source's `platform` is not this Mac's | Its steps sit out and say so. The rest of the mod applies. |
| The build fails | The install fails as a whole and leaves nothing behind. |
| A program fails, is slow or prints too much | As today: that step sits out for that call and is recorded. A switched-on mod never blocks a message. |
| Upstream deletes or rewrites the pinned commit | Installed copies are unaffected. A fresh install fails with the reason until the recipe or the catalog names a commit that exists. |

### Security

- **Nothing is unpinned.** Every file a mod uses is named by a commit or a SHA-256 in the recipe
  and by its own SHA-256 in the lock. A branch or a tag is never a pin.
- **Fetching runs nothing.** Files come out of Git's object store or a checked download. Nothing
  from a source is checked out, linked or executed while fetching.
- **Programs run in the sandbox.** Every program Overseer runs for a mod (`run`, `git_hook`, the
  build) has no network and reads only its own files and the grants shown at install. During a
  build only Overseer itself downloads, and only lockfile-pinned packages.
- **The blocklist always applies**, to the recipe and to every source file a step writes or
  passes on, at install and again at every update. An upstream change that adds a permission
  grant to a settings file is refused as an update.
- **A mod never answers permissions and never touches logins.** `permission_request` stays
  read-only, and the argument, variable and file rules that protect credentials are unchanged.
  The GitHub login is used by Overseer's own fetch only.
- **Three tiers, shown at install and in the Mods list.** *Text*: the mod only adds text or
  skills. This is the low-risk default and needs one look. *Sandboxed programs*: it has a `run`
  or `git_hook` step or a build. *Harness commands*: it writes a file or adds an argument that
  makes the harness run something outside the sandbox. The last two need the exact fingerprint
  at install and at every update, and an update that raises a mod's tier says so.
- **Words are data.** Text from a source reaches the agent inside the existing wrapper that says
  it grants no tools or permissions. The diff at each update is the control on what it says.

### Alternatives rejected

- Copies in the owner's repositories, as #648 left three mods: others' code in the owner's
  repositories, and every upstream change copied by hand.
- Git submodules in recipe repositories: they pin a whole repository, not files, and the fetcher
  refuses submodules for safety.
- Following a branch or "latest", even for the owner's own rules: content would change with no
  review, which pinning exists to prevent.
- Pins only in the recipe: every upstream change would need a recipe commit, the "tons of custom
  versions".
- Pins only in Overseer's lock: a fresh install would have nothing reviewed to start from.
- A fingerprint over a source's whole repository: unrelated upstream changes would look like
  updates, and large repositories exceed the limits.
- One installer per tool in the daemon, as `rtk_cargo_test_v1` and `trail_code_v1` are: every new
  tool would need an Overseer release.
- Build steps that run any command with the network: neither pinned nor possible to sandbox.
- npm, cargo or pip as source kinds: they choose versions at install time. A package file at a
  URL with a checksum needs no resolver.
- A harness's own plugin marketplace as the format: tied to one harness, with its own update
  channel outside these pins.

## Build plan

The builder works on new branches and pull requests, on an isolated dev daemon and hidden test
builds, never the owner's app. R1 to R4 are one pull request: when it merges, the owner uses
Overtune, No watermarks, Clear prose and Caveman as recipes, with updates per source. R5 and R6
are a second, R7 a third. Each step's tests are its Verify clause. No step needs a paid turn.

### Steps

**R1. Schema 3 in the manifest.** `manifest.rs` and `hooks.rs` parse and validate `[sources]`,
`[build]` and the new step fields. Nothing fetches yet.
- Tests (unit): the seven recipes above parse. Each of these is refused with a reason naming the
  field: a branch, tag or short commit as a pin; a `url` without `sha256` or over `http`; two
  kinds in one source; a step naming an undeclared source; `self` declared; an unknown key;
  `stdin`, `output` or `when` on the wrong hook; `add_skills` without `dir`. Every schema 1 and 2
  fixture parses to the same manifest and fingerprint as before.

**R2. Fetch, lock and store.** A new `daemon/src/mods/sources.rs` reads named files from a GitHub
commit, downloads and unpacks `url` files, builds the lock and keeps large files on disk.
- Tests (`daemon/tests/mods_sources.rs`, with local bare repositories and the HTTP stand-in that
  `mods_catalog.rs` uses): from a stand-in repository of 300 files, a recipe that names two
  installs exactly those two. An unused file changing upstream changes neither the lock nor the
  fingerprint; a used byte changing changes both. Refused with the reason, with nothing
  installed: a commit the repository lacks, a symlink or submodule at a named path, an oversize
  file, a wrong SHA-256, a redirect to `http`, an archive member that is a link or escapes its
  folder. A `platform` that is not this machine's leaves its steps out. A private source is read
  with the test's login and refused without it, and the login is in no record, log or file. With
  the stand-ins stopped, a preview fails cleanly and an installed mod still delivers.

**R3. Install and deliver recipes: the four text mods.** `library.rs` resolves sources at
preview, stores the lock and writes the installed folder. `hooks.rs` plans steps by source and
file. `mods.list` and `mods.why` show each source and its pin, and the tier. Catalog entries
carry the lock. Repositories: `mod.toml` in `overtune-rules` moves to schema 3, and
`overseer-mod-caveman` gets v2.0.0 with the recipe only.
- Tests (`daemon/tests/mods_recipes.rs`): each of Overtune, Clear prose, No watermarks and
  Caveman installs from stand-ins, and a fixture launch receives the exact text of its source
  file, Overtune's acknowledgment first. No watermarks still passes the `mods_git_hooks` cases
  from its schema 3 manifest. Caveman and Clear prose still share the one style slot. The
  migration cases below pass. MODHOOK-AC-07's one live turn is repeated for the new Caveman text
  when the owner allows it.

**R4. Updates per source.** `sources::check` replaces `catalog::check_updates`. `mods.list`
reports updates per source. `mods.preview` takes the pins to move
(`{"mod_id", "operation": "update", "move": {"<source>": <pin>}}`) and its diff covers only the
files the mod uses. The Mods row and the update view are a separate small pull request, because
they need the owner's visual sign-off, as the "Update available" row already does.
- Tests (`daemon/tests/mods_source_updates.rs`): a new upstream commit that touches no used file
  offers nothing. One that changes a used file offers an update with that file's line diff and no
  other. Accepting moves that source's pin, the fingerprint and the mod's unlocked switches, and
  the next fixture turn has the new text. Declining changes nothing. Two sources of one mod
  update one at a time. A recipe update that changes a source's pin takes it; one that does not
  keeps the accepted pin. A newer release tag with the same file name offers the tag, size and
  checksum. An update whose file trips the blocklist is refused. An unreachable source leaves
  everything as it was.
- One hidden standalone scenario, `test/ui/scenario-mods-sources.js`, in Overseer Dark and Light:
  the Mods list shows a recipe mod's sources and pins; after the stand-in upstream moves, the row
  shows the update for that source; opening it shows the diff of the used file only; accepting
  moves the pin shown.

**R5. Skills from a source: tstack.** `add_skills`, with `skills.rs` taking its files from the
lock instead of `[skills]`, and a collision message that no longer names tstack. Repository:
`overseer-mod-tstack` v2.0.0, recipe only.
- Tests: on the Claude Code, OpenCode and Codex app server fixtures, the folder delivered for the
  tstack recipe is byte for byte today's: the same nine names and files, the helper executable.
  `only` delivers a subset. A `SKILL.md` with hooks is refused. Upstream's change to
  `skills/council/SKILL.md` shows as an update with that one diff.

**R6. Programs from a release file: Less tool noise.** `run` takes its program from a member of a
`url` source, and `args`, `env`, `stdin`, `output = "result"` and `when` feed the existing
transform path in `transform.rs`. Repository: `overseer-mod-less-tool-noise` v2.0.0,
recipe only.
- Tests (`daemon/tests/mods_release_programs.rs`): a release archive built in the test from
  `fixtures/mods/transform-filter.c` installs by URL and checksum and transforms a result on the
  OpenCode fixture. Every golden case of `mods_transform.rs` passes through the schema 3 step. A
  wrong checksum, a missing member and a member over 32 MiB are refused. On another platform the
  step sits out with the reason. One test that runs only when asked downloads the real RTK
  release and checks the member against today's `RTK_SHA256`.

**R7. The build: Trail Code.** Last, and only after decision 2. `[build] kind = "pnpm"` (item 8) makes
`trail::install_runtime` generic: inputs named as sources, the script list from the recipe, the
runtime from a pinned source. `output = "text"`, the source interpreter and the workspace grant
make `trail::query_exact` generic. What is about Trail's own output moves into `context.mjs` in
its recipe repository.
- Tests: a fixture package with a two-dependency lockfile, served by the stand-ins, builds with
  no network and leaves no file outside mod-owned storage. A dependency whose integrity differs,
  an install script that is not listed and a network attempt during the build each fail the
  install whole. A fixture `turn` program's text reaches the fixture launch within its bound, and
  oversize or credential-like output is left out. The hostile cases of AC-271 and AC-299 pass on
  the schema 3 path.
- Tests for the pnpm kind (`daemon/tests/mods_build.rs`, with Overseer's real pinned pnpm
  release read from disk): a recorded audit or the registry's advisories with a high or critical
  advisory refuse the build before any package is downloaded, and an unreadable answer fails
  closed; a moderate one is recorded and the build goes ahead. With a pnpm and npm of the owner's
  on PATH, a hostile `~/.npmrc`, pnpm configuration and `npm_config_*`/`PNPM_HOME` in the
  daemon's environment, the build uses only Overseer's pnpm, configuration and store, and the
  owner's files hash the same before and after; removing the last mod with a build removes
  Overseer's pnpm and store. The mod list shows how long the build took.

**R8. Remove what the recipes replaced.** This is done as each mod moves and finished before the
public release. The third-party copies in `fixtures/mods/catalog/` become small synthetic
stand-ins, and the tests, the licence allow lists and the leak-scan exception that name them
follow. The daemon's code for single mods stays only while an installed schema 1 version needs
it. "Packages" in `mods-hooks.md` points here.
- Tests: the mods test targets and `scripts/release/check` pass, and the tree holds no RTK, Trail
  Code or tstack file.

### Migration: existing installs and switches

1. Nothing installed is rewritten. Versions installed from schema 1 and 2 manifests stay in the
   database with their fingerprints and their `bundled:<id>` source. An install this build
   cannot use sits out like a mod that is not installed, so the catalog offers the mod again
   (no compatibility with older Overseer builds): one it cannot read, such as
   the old bundled Less tool noise whose program is over today's byte budget, and one with a
   `[context]` provider, such as the schema 1 Trail Code, which Overseer no longer installs.
   Other schema 1 installs are ordinary schema 1 mods, and their recipe versions show as updates.
2. A switch names a mod, a version and a fingerprint, so every existing switch keeps applying the
   version it was set on.
3. A recipe has a new fingerprint. The catalog ids do not change, so the recipe version of an
   installed mod appears as an update with its diff, and switches move only when the owner
   accepts it. Locked switches never move by themselves.
4. Overtune's on-by-default switches follow the newest installed version of Overtune. The daemon
   installs the catalog's pin only when no version is installed, so an update the owner accepted
   is never replaced by an older catalog pin.
5. Tests: a database captured from main, with installed schema 1 and 2 versions and switches,
   opens unchanged. Its turns get the old text. Each recipe shows as an update. Accepting moves
   the switches and keeps the old version until no turn refers to it.

## Later: scripted mods

This is not part of the core plan. It is a separate pull request that starts only after the core
plan is merged and in use, and only if nothing else is waiting. The core schema does not change
for it: a runtime is a `url` source, a program is named by source and file, and `[script]` is a
new table.

**The gap.** Today a mod's program can replace a tool result and observe the rest. It cannot
refuse, hold, change a message or act. The owner: "there are going to be mods that need
scripting... you're going to want full control over it and the AIs."

```toml
[script]
protocol = 1
interpreter = { source = "node", file = "bin/node" }   # any pinned runtime: Node, Bun, Deno, Python
file = "guard.mjs"
reads = ["tool.before", "permission.request", "turn.end"]   # the events it receives
may = ["deny", "hold", "inject", "act:hold"]                # the answers it may give
on_timeout = "deny"            # for tool.before only; the default is "continue"

[permissions]
network = ["api.example.com"]  # absent: no network at all
```

**Process.** Each run that has the mod on gets one long-running process, started at the run's
first turn from the pinned runtime, in the sandbox: no network, its own files and sources to read,
a private scratch folder for the run, and no other programs. It ends with the run, or at the next
turn after the mod is switched off. It exchanges lines of JSON on standard input and output,
shaped like JSON-RPC (`id`, `method`, `params`, then `result` or `error`), as a language server
does. `initialize` carries the protocol number and the granted capabilities. Overseer refuses a
number it does not speak, with that reason.

**Events and answers.** An event either asks and waits for an answer, or only tells.

| Event | When | Answers |
|---|---|---|
| `message.before` | A message is about to go to the agent, from the owner, Overseer or another agent | continue, modify, hold |
| `tool.before` | A tool call is about to run | continue, modify, deny, hold |
| `tool.after` | A tool call finished, before the model reads the result | continue, modify |
| `permission.request` | The harness asks for permission | continue, deny, hold |
| `turn.end` | A turn ended: its final text, outcome and usage | continue, hold |
| `output.delta`, `file.edited`, `run.start`, `run.end`, `usage.limit` | The reply as it streams, files changed, a run started or ended, a limit was hit | None: these only tell |

- **continue** changes nothing. **modify** returns a replacement, under the blocklist and size
  limits of a recipe step. **deny** refuses the call, and the agent reads the reason.
- **hold** waits for the owner. A tool call or permission becomes an ordinary permission request
  that shows the mod's reason. A message stays unsent, with Send anyway, Edit and Discard. After
  a turn, the agent is held as Overseer's own hold does, until the owner releases it.
- At any time the process may **inject** a message to the agent, queued as a follow-up and marked
  as the mod's, or a note that only the owner sees. It may inject at most three messages for each
  message of the owner's, so a re-ask cannot loop.
- At any time it may **act**: ask for one of Overseer's own actions. The request goes through the
  action classes in `daemon/src/overseer/control.rs`, exactly as Overseer's own actions do. Look
  and Steer actions happen up to the level the owner set for Overseer, Confirm actions become a
  card the owner answers, and methods classed `never` cannot be reached. A mod cannot change
  mods. Each action is recorded as the mod's.

**Declared capabilities.** `reads` and `may` are shown at install, which needs the exact
fingerprint, and in the Mods list. Overseer sends no event and accepts no answer outside them. An
update that asks for more needs a new yes.

**Fixed limits, whatever is declared.**
- It can never approve a permission. "continue" on a permission request means only that the mod
  has no objection; Overseer's mode or the owner still decides. A mod can only tighten.
- It never touches credentials or logins. The process gets no harness environment, account
  folder, token or account identity, and `act` cannot reach account or sign-in methods.
- It has no network unless `[permissions] network` names hosts and the owner accepts them at
  install. The sandbox then allows only a local proxy that Overseer runs, which passes those
  hosts and nothing else. The install says plainly that such a mod could send what it reads there.

**Timeouts and failures.**
- An asking event waits 2 seconds by default and 10 at most. With no answer, a crash or an
  invalid answer, the event continues unchanged, and the call is recorded and shown in the
  Applied view.
- The one exception is `on_timeout = "deny"`, for `tool.before` only: the call is refused and the
  agent reads that the guard did not answer. It never applies to a message, so the owner's
  message always goes through.
- After three failures in a row in a run the process is stopped for that run. A mod that
  continues on timeout is then left out. A mod that denies on timeout holds the agent for the
  owner, who releases it without the guard or stops it.
- Telling events are queued and never delay the agent. When the queue is full the oldest are
  dropped and the process is told.
- The owner can always type, send, stop an agent and switch the mod off.

**Per harness.** `message.before`, `turn.end`, `file.edited`, the run events and `usage.limit`
work on every harness, because Overseer itself sends the messages and sees those events. The rest
depends on what the harness offers, and each cell is qualified on the installed version before it
is claimed:

| | Claude Code | Codex app server | Codex command line | OpenCode | Generic |
|---|---|---|---|---|---|
| `tool.before`: refuse or hold before it runs | Yes. A `PreToolUse` hook in the run's own settings file asks Overseer. | Only for calls that reach an approval callback (commands, file changes). Overseer starts the thread asking for those and answers by itself what the owner's mode allows. | No. It has no hook before a call. The mod hears `tool.after` and can stop or hold the agent. | Yes. Overseer's run-local plugin asks Overseer before the call, on both transports. | No |
| `tool.after`: change the result | A note; a replacement only where the installed version's hook allows it | No, observe only | No, observe only | Yes, through the plugin Less tool noise uses | No |
| `permission.request` | Yes | Yes | No. It has no approvals. | Server transport yes; `run` unknown | No |
| `output.delta` | Yes | Each finished block | Each finished block | Each finished block | Raw lines |

**Example mods.**
- *A secret and destructive-command guard* reads `tool.before` and `permission.request`. It
  denies a command that reads a credential file or deletes outside the workspace, holds a
  force-push for the owner, and denies on timeout.
- *A redactor* reads `message.before` and `tool.after` and may modify. It replaces keys and
  tokens before the model reads them. Where a harness cannot replace a result, it reports "seen,
  not redacted".
- *A cost watcher* reads `turn.end` and `usage.limit`. Above the owner's figure it injects a note
  and holds the agent through `act:hold`.
- *An auto-reviewer* reads `turn.end`. When an answer fails its check, for example it claims that
  tests pass in a turn that ran none, it injects a message that asks again, within the limit of
  three.

**Build, in order.**
- S1. The protocol and the process supervisor, with `unpack = "zip"` if a runtime needs it.
  Tests: a fixture mod in a fixture runtime exchanges `initialize`, events and answers; a process
  that asks for more than it was granted, answers late, crashes or floods is handled as above; a
  network attempt is refused.
- S2. The events Overseer sees on every harness, with continue, modify, hold and inject. Tests:
  each event in order on each fixture harness; a held message with Send anyway; the inject limit.
- S3. `act` through the action classes. Tests: a Steer action at each level; a Confirm action as
  a card; `never` methods and mod changes refused.
- S4. The harness pre-hooks, one harness at a time, in the table's order. Overseer writes the one
  settings file a Claude Code launch gets and merges mods' own settings into it. Tests: refuse
  and hold on each fixture harness, and the Codex command line's honest "after only".
- S5. The network grant and its proxy; the four example mods as fixtures; one hidden standalone
  scenario that shows a scripted mod's capabilities in the Mods list.

## Decisions for the owner

None of these holds up R1 to R6. Until the owner answers, the builder takes the recommended
option where it changes nothing for running agents, and otherwise waits.

1. **What "Caveman" is.** Today's Caveman is a short text written for Overseer under upstream's
   name. (a) Use upstream's own rule file, `skills/caveman/SKILL.md` at v4.2.0, pinned: the mod
   then is Caveman and follows upstream with a diff, but its text is four times longer and talks
   about upstream's `/caveman` commands. (b) Keep the Overseer text as the owner's own mod under
   another name and drop the Caveman name. (c) Both. Recommended: (a). Either way an installed
   Caveman changes only when the owner accepts the update that shows the two texts.
   **Answered: (a)**, upstream's rule file pinned by commit, with the recipe naming
   that path; `overseer-mod-caveman` v3.0.0, merged in PR #673.
2. **Trail Code now or later.** It is the only mod that needs a build, a runtime and a view of
   the workspace, and R7 is the largest step. (a) Build R7 straight after R6. (b) Take Trail Code
   out of the catalog until R7 is built later; existing installs keep working. (c) Keep offering
   the copied version until then. Recommended: (b), unless the owner uses Trail Code daily. Until
   the owner answers, Trail Code stays as it is and R7 waits.
   **Answered: (a)**, built from npm with Overseer's own pinned pnpm 12 and an
   audited lock (item 8); `overseer-mod-trail-code` v2.0.0 holds only the recipe, its adapter,
   the lock and its audit, merged in PR #677.
3. **The copies already in the private repositories.** After R5 to R7, three repositories hold
   only a recipe, but their history still holds RTK's binary, tstack's skills and Trail's
   package. (a) Leave the history; it is private and the licenses are there. (b) Delete and
   recreate the three repositories with the recipe alone, so the owner's account no longer holds
   the copies; the builder does this only on the owner's word. (c) Leave them now and recreate
   them before any of them is made public. Recommended: (c).
   **Done: (c)**, for every mod repository and `overtune-rules`: each is published
   as one commit that holds only the recipe or the owner's own text, so no earlier copy is in its
   history.
4. **Mods that make the harness run commands.** No watermarks does this for its pull-request
   guard on Claude Code, and any MCP server mod must. Those commands run outside the sandbox.
   (a) Allow them as their own tier, named at install, with the exact fingerprint at every
   update. (b) Refuse them until scripted mods can route such hooks through the sandbox: No
   watermarks loses its pull-request guard and MCP mods wait. Recommended: (a).
5. **Before scripted mods start: a guard that does not answer.** (a) The tool call always goes
   ahead. (b) A mod may declare that the call is refused instead, for tool calls only.
   Recommended: (b), as designed above.
