# Licences

Overseer is licensed under **MIT OR Apache-2.0**, the way Rust projects
such as Bevy are: `LICENSE-MIT` and `LICENSE-APACHE` at the root, `license = "MIT OR Apache-2.0"`
in every Cargo.toml and package.json Overseer owns, and the README's licence section with its
contribution clause. The copyright holder is the one named in `LICENSE-MIT`. `extension/LICENSE`
carries both texts, because the extension and the app's startup extension ship it on its own.

## How third-party licences are checked

Standard tools do the work; the licence check only runs them in order and joins what they write.
It is shared with beelol's other repositories (agent-engine uses it too): the script, the
cargo-about template and the CI step live in the public
[beelol/license-check](https://github.com/beelol/license-check) repository, and Overseer pins it by
commit on the `uses: beelol/license-check@<commit> # <tag>` line of `release-hygiene`, like every
other action. `scripts/release/licenses` is a few-line wrapper that fetches that same commit once
into `target/license-check/` and runs it, so a local run and CI run the same code. Overseer keeps
only its config (`deny.toml`, `about.toml`, each `.licensee.json`, `REUSE.toml`, `LICENSES/`) and
what the check writes. To update the check, move that line to a newer commit and tag, run
`scripts/release/licenses generate`, and commit both.

`generate` writes [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) and the coverage report
[docs/licenses/COVERAGE.md](../licenses/COVERAGE.md); `check` does the same and also fails when
either file differs from what is committed. Both fail when a count that must be 0 is not. Every run
also writes its full report, with the file counts and a row for every file, to
`target/licenses/COVERAGE.md`, which is not committed. CI (`release-hygiene`) runs `check` on every
pull request, puts the run's report in its summary and keeps it, with the committed files, as the
`licence-coverage` artifact.

| What ships | Tools (pinned) and their config | What fails |
| --- | --- | --- |
| Rust crates of the daemon, the TUI, the voice listener and the shared crate (`Cargo.lock`, the `about.toml` targets) | cargo-deny 0.21.0 (`deny.toml`: licences, bans, advisories, sources); cargo-about 0.9.3 (`about.toml`: the texts) | a licence `deny.toml` does not allow, a banned crate, an advisory, a registry or git source it does not list |
| npm: every folder with a `.licensee.json`: the phone app (`phone`), the phone client library (`phone/core`) and the review UI bundle (`extension/branch-diff/tooling/review`, whose `dependencies` are what the bundle contains) | licensee 12.0.2 (`.licensee.json`) on the production dependencies; license-checker-rseidelsohn 5.0.1 for the licence files | a package whose licence `.licensee.json` does not allow |
| Every file in the repository: Overseer's own, and the vendored files and assets that ship (icons, fonts, sounds, images, vendored JavaScript) | reuse 6.3.0 (`REUSE.toml`, the texts in `LICENSES/`) | a file with no licence or copyright, a licence whose text is not in `LICENSES/` |

Install the pinned tools once with `scripts/release/licenses install` (cargo-deny 0.21.0,
cargo-about 0.9.3 with its `cli` feature, and uv when it is missing); the npm tools run through
`npx` and reuse through `uvx`, each at its pinned version. The npm packages are installed for darwin/arm64, the platform the
apps are built on, so every machine gets the same result. Dual-licensed crates are taken under
Apache-2.0 (the first licence in `about.toml`'s `accepted`), which keeps the notices short.

**The coverage report** sets the tools against each other. For each source it counts the packages
expected from an independent list (Rust: `cargo tree`; npm: `package-lock.json`; files: `git
ls-files`), how many of them the notices cover, and how many are missing, have no licence text or
are not allowed; those three must be 0. Then it lists every shipped package with its licence, a link
to its text in `THIRD_PARTY_NOTICES.md` and a link to its upstream or registry page, and every file
with its licence, its copyright and a link to its text (a vendored file's notice, or the licence in
`LICENSES/` for Overseer's own work).

The committed copy keeps the per-package tables, which change only with a lockfile, and gives the
files as a verdict: their row says every file and 0 missing, without a text or not allowed, with no
count, and there is no row per file. Adding or removing a file therefore never makes it stale, so
pull requests made side by side do not have to regenerate it; a file without a licence still fails
the check. The run's report in `target/licenses/` has the counts and the table of every file.

**`REUSE.toml`** covers Overseer's own source, documents and tests by folder. Pictures, fonts and
sounds in the folders that ship, and vendored files, are deliberately left out of those patterns:
each is listed with its licence and copyright, so a new one fails `reuse lint` until someone records
where it came from.

## Decisions

A licence outside the allow lists is added for the one package or file it covers, and that entry is
the record of the owner's decision.

| Package or file | Licence | Entry | Why |
| --- | --- | --- | --- |
| lightningcss (phone, build time) | MPL-2.0 | `phone/.licensee.json`: `lightningcss`, `lightningcss-darwin-arm64` 1.x | Owner accepted, as recommended: file-level copyleft; an unmodified build-time CSS tool from Expo's Metro config, its source public on npm |
| caniuse-lite (phone, build time) | CC-BY-4.0 | `phone/.licensee.json`: `caniuse-lite` 1.x | Owner accepted, as recommended: browser-support data; the attribution is in the notices |
| Codicons (the extension's and the phone's icon font) | CC-BY-4.0 (font), MIT (CSS) | `REUSE.toml` annotations for those files | Owner accepted, as recommended: the attribution is in the notices |
| exit 0.1.2 (phone) | MIT | `phone/.licensee.json`: `exit` 0.1.2 | Its package.json uses the old `licenses` array, which licensee cannot read; its LICENSE-MIT file is MIT |

node-forge is `(BSD-3-Clause OR GPL-2.0)` and passes under BSD-3-Clause. agent-link-core, a Cargo
git dependency, comes from the public beelol/agent-engine repository with its licence files, and the
licence check comes from the public beelol/license-check. The release check fails when either
can't be fetched without credentials.

## What the script adds to the tools

Each is a gap no standard tool fills; nothing else in the script reads licences (the shared
repository's README has the same list).

1. **NOTICE files.** Apache-2.0 asks that a package's NOTICE file be passed on. cargo-about does not
   read them and license-checker only names them, so the script adds their text.
2. **Packages that ship no licence file.** Some npm packages (react-native's and Metro's among
   them) declare a licence but ship no file, and license-checker then points at their README. The
   script gives them the standard text of the licence they declare, from the SPDX licence list at a
   pinned tag, and the coverage report says so.
3. **The expected counts and the join.** The lockfile entries an install gets on darwin/arm64 (npm),
   the crates `cargo tree` lists for each workspace member (Rust, for the `about.toml` targets and
   the features `deny.toml`'s `[graph]` names), git's files without the ones the REUSE
   specification exempts; then each package's status from the tools' JSON.

## Not shipped

| What | Why |
| --- | --- |
| Claude Code, Codex and OpenCode, pinned in `daemon/harness-pins/` | the daemon installs them from npm on the user's Mac; they are not redistributed |
| The standalone app's Code OSS / VSCodium build (`standalone/pins`) | MIT; its own `ThirdPartyNotices.txt` ships inside the app |
| `phone/model`, `phone/integration`, `test/browser`, `extension/tooling/vsce` | test and packaging tools: no `.licensee.json` |
| `fixtures/` (npm, Go and Python test projects) | test fixtures; `osv-scanner` still reports their advisories |
