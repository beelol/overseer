# The owner's data baseline: build 3fa8912f0

Production on the owner's Mac runs build 3fa8912f0 (deployed). The owner's rule of that day removes every upgrade path from older Overseer builds, but the database and settings production wrote must keep opening with nothing lost. `daemon/tests/owner_data_baseline.rs` opens this folder with the current daemon and checks that.

- `overseer.sql` and `learning.sql`: `sqlite3 .dump` of the two database files a 3fa8912f0 daemon wrote (after a WAL checkpoint). The test restores them into a temporary data folder.
- `answers.json`: what that daemon answered for the same reads (`ids`), the parts the current daemon must answer the same way (`kept`), and the tables it may rewrite just by starting (`rewritten_on_start`). Only `owed_reports` is there: the reports owed to Overseer about the two finished agents are long overdue in a fixture, so the daemon marks them delivered as soon as it starts, as it would on the owner's Mac. `relabelled_on_start` names the one other change a start makes: this computer's three sign-ins, saved as `<harness> (existing login)`, get their first label, their provider's name (every account has a label); the rest of their rows stays.

How it was made: a throwaway integration test, built at 3fa8912f0 in its own worktree with `HOME` and `OVERSEER_HOME` set to temporary folders, started that build's daemon with the synthetic Claude fixture (`fixtures/fake-harness/claude-fixture.js`), and then:

1. set Continuity settings (`retryForHours` 12, `stallSeconds` 60, `preferredModels` `qwen3:8b`), turned audio on, kept two notice kinds, set the agent limit to 3 and added a group named Work;
2. ran one fixture Claude agent and one `/bin/echo` agent in the repository folder itself, archived the second and pinned the first;
3. recorded `settings.get`, `audio.get`, `account_group.list`, `client.preferences.get`, `state` and both runs' `events.list`, then shut the daemon down.

The temporary folders are written as `/OVERSEER_BASELINE_HOME` (the data folder), `/OVERSEER_BASELINE_REPO` (the repository) and `/OVERSEER_BASELINE_SOURCE` (the checkout the fixture ran from). The test puts its own folders in for the first two. Nothing here comes from the owner's real data.

Make it again only if production moves to a newer build and the owner says the old baseline may go.
