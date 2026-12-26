# Retired RFC for Gemini CLI

Overseer uses **Antigravity** for Google sessions. In Accounts, add a Google
account and sign in through Antigravity. The available models and effort levels
come from that session. A Gemini model offered by Antigravity still runs through
the official Antigravity CLI.

The Gemini CLI design in AC-338 through AC-344 is historical. The earlier
comparison of Google sign-in options is superseded by the
[Antigravity integration notes](../harnesses/antigravity-terms.md).

## Existing work

Overseer keeps conversation history, profile records and account files in
place. It does not transfer sign-in details or sessions between the two tools.
A saved Gemini CLI account cannot start a turn or receive a handoff.
Start a new Antigravity session to continue working with Google.

## Verification

Run `cargo test -p overseerd --test gemini_harness`. The tests check that an
explicit executable override cannot restore the old harness, that sign-in and
launch requests are refused, and that a saved reply and profile remain intact.

Run `cargo test -p overseerd --test antigravity_harness` to replay the recorded
Antigravity protocol sessions without a live account.
