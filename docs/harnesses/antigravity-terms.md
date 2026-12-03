# Antigravity (AGY): terms check

What Google's [Antigravity terms](https://antigravity.google/terms) and [FAQ](https://antigravity.google/docs/faq/) say about running Antigravity from another program, and how Overseer follows them.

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

## Several accounts of one person

The terms and the FAQ, checked on 2026-12-03, say nothing against one person signing in to several of their own accounts. What they forbid is sharing, pooling or reselling entitlements across several users (6(c)). They do not mention changing accounts at a usage limit, so Overseer never does that by itself for Antigravity: you choose the account.

## How Overseer stays inside the terms

- **Only the official CLI.** Overseer starts the unmodified `agy` binary in its Agent Client Protocol mode (`agy acp`), as a third-party interface over that protocol, and reads what it reports. It does not patch, wrap or replace the binary.
- **No credentials.** Overseer never reads, copies or forwards AGY's sign-in. AGY keeps that sign-in in a macOS keychain and uses it itself. Add account runs `agy`'s own login command: Overseer opens the Google page it prints and passes it the one-time code you paste. The code works only for that `agy` process, and Overseer does not keep it.
- **No model proxying.** Every turn is a full AGY agent turn with AGY's own tools and loop. Overseer does not use AGY to answer model calls for another agent loop.
- **Your own accounts, kept apart.** This Mac's own Antigravity sign-in is used as it is. Each account you add has its own home folder and its own keychain, so `agy` finds only that account's sign-in. Overseer combines no accounts and adds no way to share one.
- **No way around Google's decision.** When Google does not let an account use Antigravity, Overseer says so and stops. It does not show or open Google's page to verify the account.
