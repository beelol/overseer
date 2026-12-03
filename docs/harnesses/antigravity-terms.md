# Antigravity (AGY): terms check

Checked 2026-12-01 against Google's own pages. Neither page shows a date. Third-party reports put the rewrite on about 2026-11-30.

## What the terms allow

Section 6 of the [Google Antigravity Additional Terms of Service](https://antigravity.google/terms) allows running the unmodified Antigravity harness through its supported interfaces. Its list of allowed uses includes:

- calling it as a tool or subagent from another harness;
- using the Antigravity CLI in headless mode;
- wrapping it in a third-party UI, for example over the Agent Client Protocol;
- configuring it with MCP servers, custom agents, skills, rules, hooks or plugins.

The [Antigravity FAQ](https://antigravity.google/docs/faq/) says the same thing. It answers yes to "Can I use Antigravity CLI headless mode from another harness", for running the unmodified CLI with `agy -p`.

## What the terms still forbid

Section 6 still forbids:

- **6(a):** using Antigravity entitlements or credentials, such as OAuth tokens, inside third-party software outside the official runtime;
- **6(b):** modifying or bypassing the runtime, or repurposing the harness as a raw model proxy for another agent loop;
- **6(c):** sharing, pooling or reselling one person's entitlements across several users.

If these are broken, Google may suspend Antigravity access, and the terms say this will not affect the rest of the Google account.

## How Overseer stays inside the terms

- **Only the official CLI.** Overseer starts the unmodified `agy` binary in headless mode (`agy -p --output-format stream-json`) and reads what it prints. It does not patch, wrap or replace the binary.
- **No credentials.** Overseer never reads, copies or forwards AGY's sign-in. AGY keeps that sign-in in the macOS Keychain and uses it itself. The owner signs in by running `agy` interactively.
- **No model proxying.** Every turn is a full AGY agent turn with AGY's own tools and loop. Overseer does not use AGY to answer model calls for another agent loop.
- **One owner, one account.** The account belongs to one person, and Overseer adds no way to share it.
