# Engineering rules

Every change to this repository follows these rules, whoever writes it. They apply to the code you add or change. Do not reorganize unrelated code in the same change; moving old code to this shape is its own change.

## Crates (Rust)

- Build in three layers: crates of shared building blocks, one crate per capability, and thin apps (the daemon, the terminal app) that connect them.
- Give each new capability its own crate. Adding or removing it then touches one folder and a few lines in the app.
- Dependencies point one way: app, then capabilities, then building blocks. A capability crate never depends on another capability crate; move what both need into a building-block crate.
- Each crate builds and tests alone (`cargo test -p <crate>`), has its own `Cargo.toml` with a one-line `description`, and lists only the dependencies it uses.
- Name a package after its folder.
- Keep heavy dependencies (database, network, terminal, audio) out of crates that only define types or logic. Put them in a separate crate or behind an optional Cargo feature.
- Pass in what belongs to one app (paths, names, addresses, limits) through arguments, a config struct or a trait. A crate with one app's values built in cannot be reused.
- Set shared versions, edition, licence and dependency versions once in the workspace `Cargo.toml`.
- Keep the app thin: a command reads its options, turns them into the capability's own plain arguments struct, and calls it. Capability crates do not depend on the command-line parser.

## Files and names

- Put one operation, command or main type in each file, and name the file after it: `resize_image.rs`, `session_store.rs`. A reader finds code from the file list alone.
- Never create a catch-all file such as `utils`, `helpers`, `misc` or `common` in source code. Name the file after what its code does.
- When several files share a subject, group them in a folder named for it (`models/pick.rs`, `models/budget.rs`), not with a shared prefix in one flat folder.
- Keep `lib.rs` and `mod.rs` short: a `//!` line saying what the crate or module is for, the `mod` lines and the `pub use` lines. The logic lives in named files.
- Organize product code by feature first, not by technical layer. Files that change together live together.
- There is no line limit. Size follows from one operation or type per file and a few steps per function.

## Functions

- Write each function as a few plain steps that read top to bottom, with a blank line between steps and before the final result. Do not separate every statement, and keep the arms of a `match` together.
- Keep method chains to about three simple links. Break longer ones into named values.
- Put no branches or several statements in a closure inside a chain. Use a loop, `if let`, `let else`, `match`, an early return or a small named function.
- Write fallbacks as named values in order, then choose: `let shown = ...; let listed = ...; shown.or(listed)`, not `.map().filter().or_else().unwrap_or()`.
- Work values out before a struct literal or a call, not inside it.
- Replace a closure that captures state and takes many arguments with a type or a function. Arguments that travel together become a struct with named fields.
- Name a value for what it is when it lives more than a line or two: `candidate`, not `c`.
- Split a long function only where a part has its own purpose and name. Add no one-line wrappers.
- Before rewriting a function, make sure tests cover its branches; add missing ones against the old code first. Keep its order of effects and its error text.
- In code that guards security (encryption, pairing, credentials, process control), change spacing only; rewrite it only as its own reviewed change.

## Reuse and one system per concept

- Before writing a function, component or test helper, search the repository for one that does the job, and call or extend it.
- When a second place needs the same logic, move it to one named function in a shared crate or module and call it from both. Never paste it or rewrite it under another name.
- Implement each kind of side effect (writing a file, starting a process, uploading) once. When several features run the same kinds of steps, have them return the steps as data for one shared executor.
- Add a new variant by implementing the existing trait in its own file and registering it in one place.
- One system owns each concept: extend it, and merge duplicates rather than adding a third (see [AGENTS.md](../AGENTS.md#one-system-per-concept)).
- Add no product-specific special cases or hard-coded identifiers unless the change asks for that behaviour.
- Read state from typed events and responses when they happen. Never guess it from silence, timeouts, polling or searching text; if a tool does not report something, do not support it yet.
- Never decide a user's intent with keywords, regular expressions or counts; ask the model and check its structured answer.

## Libraries and tools

- Use the ecosystem's standard library or tool with its own config and a few lines of glue. Write custom code only for a named gap, and name the gap in the pull request.
- Prefer native language, platform and framework features over hand-written versions.
- Every new dependency has an allowed licence (`scripts/release/licenses check`) and is pinned; tools are pinned to exact versions.

## Public API and errors

- Re-export at the crate root only what callers need; keep the rest private or `pub(crate)`.
- Library code returns `Result` for anything that can fail. It does not panic, print errors or exit; only the app's `main` prints the error and sets the exit code.
- Each error says what failed and on what: "failed to copy A to B".
- Give a library its own small error type when callers must tell failures apart; plain context on a general error type is enough in app code.

## Comments and docs

- Comments are short: one line where the code needs it, no prose explanations. Trim long comments in code you touch.
- Each crate and module starts with a `//!` line saying what it is for; public items get a short `///` line when the name does not say it.
- No `TODO`, placeholder or omitted section in committed code.

## Tests

- Every feature ships with its tests.
- Rust tests live in the crate's `tests/` folder, not in `#[cfg(test)]` modules inside source files.
- A folder in `src/` has the same folder in `tests/`, with a `main.rs` listing its files, so it builds as one test program.
- Name each test file after what it tests.
- Test through the public API. If a private function seems to need its own test, test it through its caller or move it where it is public for a real reason.
- Shared test setup goes in `tests/common/mod.rs`, the one place a `common` name is right.
- Use real temporary folders and small stand-in programs instead of mocks, and check the result on disk or in the output.
- Test an app by running its built binary, grouped by command.
- Outside Rust, follow the repository's test layout (`test/unit/`, `test/ui/`), one file per subject, named after it.
- Fixtures match what the real tool prints, recorded or read from its source. A flaky test is fixed or deleted.
- Run a new test repeatedly before calling it proven: a Rust test 10 times, a UI scenario 3 times.

## Pull requests and commits

- One change per pull request.
- When you move code and change it, use separate commits: moves first with no edits, then the changes.
- Before you finish, check that you added no second copy of an existing function, no catch-all file, no test inside a source file and no dependency from one capability crate to another.
- Run `cargo clippy` with warnings as errors, rustfmt on the code you changed, and the tests of each crate or module you changed.
- Commits follow Conventional Commits with a one- or two-sentence body, and carry a `Signed-off-by` line ([CONTRIBUTING.md](../CONTRIBUTING.md)).
