# RFC: Simple account governance

Status: proposed. Tracked by
[AC-46](../overseer-rfc.md#gate-i--future-owner-requests) in the main RFC.

## Problem

Today Overseer has *profiles*, one per harness. Each is either an "existing login" (the
harness's default credential folder, which may be shared with a desktop app and switch
accounts underneath you) or an isolated credential folder. That works, but it is organised
around harnesses instead of the thing people actually own: accounts. Adding the same ChatGPT
account for `codex` and `codex-app` should not be two decisions. It should also be obvious
which account a run will bill to.

## Goal

An ultra-simple account list:

1. **Add an account**: choose a provider (Claude / Anthropic, OpenAI / ChatGPT, Devin once it
   has an account login), give it a name, and sign in with that provider's own login flow.
2. **See its state**: signed in or not, plan, and a short identity fingerprint (never the
   email or token), plus the last time it was used.
3. **Pick it for a task**: New Task first chooses the harness, then shows only the accounts
   compatible with that harness, as tiles.
4. **Re-sign in or remove it**, affecting only that account.

## Model

| Concept | Meaning |
| --- | --- |
| Provider | Who issues the login: `anthropic`, `openai`, `devin`, … |
| Account | A named provider login owned by Overseer: its own credential folder (0700), identity fingerprint, plan, status. |
| Harness compatibility | Static map of harness to accepted providers: `claude` → anthropic; `codex`, `codex-app` → openai; `opencode` → local models only (no OpenCode sign-in, no cloud provider through OpenCode); `devin` → devin; `generic` → none. |
| Linked desktop login | An account entry that points at a harness's default folder (e.g. `~/.codex`, `~/.claude`) is labeled **follows <app>**. It is never logged out by Overseer, and the task picker warns that it can change when the app switches accounts. |

One account can serve several harnesses: the daemon derives each harness's credential
folder from the account (`CODEX_HOME=<account>/codex`, `CLAUDE_CONFIG_DIR=<account>/claude`,
`XDG_DATA_HOME=<account>/opencode-data`; OpenCode's holds only local-model configuration). Signing in once per harness family remains
possible where a harness keeps its own separate store. The UI makes that a visible "sign in
for <harness>" step on the account, not a separate account.

## Rules (carried over and made explicit)

- The harness's own login only. No personal access tokens, and no API-key fallback. A Claude
  account may use an API key (AC-350, below); a Codex or Gemini account whose harness reports an
  API-key login shows as *not usable*. The owner's exception for OpenCode API keys (AC-345, below)
  is set aside: OpenCode is local-models only.
- Credentials never enter Overseer's database or events. Only a one-way identity
  fingerprint, the plan and timestamps are stored.
- Removing or signing out an account touches only its own folder. Desktop logins are
  read-only to Overseer.
- A run records the account it used. Switching the desktop app's account never changes a
  fixed account.

## UI sketch

- **Accounts** view: one row per account, with a provider icon, name, plan, status dot,
  "follows ChatGPT app" badge where applicable, and inline Sign in / Re-sign in / Remove.
- **New Task**: harness tiles, then compatible account tiles (disabled tiles explain why,
  e.g. "not signed in", "needs an OpenAI account"), then workspace and prompt. Styling is
  covered by AC-47.

## Migration

Existing isolated profiles become accounts of the matching provider. The system profiles
(`system-codex`, `system-claude`, `system-opencode`) become linked desktop logins. Run
history keeps its profile ids, mapped to the new account ids.

Owner: no backward compatibility with old Overseer versions. This conversion was done once by builds older than the owner's
deployed build (3fa8912f0), whose data already holds accounts. Current builds open only data in that
shape and migrate nothing (PRs #771 and #827).

## Out of scope

Quota-aware routing between accounts, automatic failover, shared team accounts and billing
reports remain later work (see the main RFC's later roadmap).

## Acceptance

AC-46 in the main RFC is the acceptance criterion. Its Verify clause covers:

- adding an account per available provider through the UI;
- only compatible accounts offered per harness;
- the desktop-linked versus fixed account behavior when the desktop app switches accounts;
- re-sign-in and removal isolation.

## API keys for Claude accounts (AC-350)

- **Signing in.** Sign In on an added Claude account asks: Claude account, or API key. API key runs
  `claude auth login --console` in the account's own `CLAUDE_CONFIG_DIR`. Claude Code opens the
  Anthropic Console, makes a key and stores it itself. The terminal app does the same with `S`. The
  Mac's own Claude login is signed in to outside Overseer; if it uses a key, that shows too.
- **Where the key is.** In the macOS Keychain, in the entry Claude Code names after the account's
  config folder. Overseer never reads it, so it can't be in the database, settings, launch files,
  arguments, logs, events, transcripts or on the phone. Each agent's Claude Code finds it through
  its own account's folder. Keys in the environment are still stripped from every harness.
- **What Overseer keeps.** `claude auth status` says the method (`api_key`). Overseer keeps
  `api_key` in the place of the plan, and every surface shows "API key" there.
- **Who picks it.** Only the owner. `daemon/src/api_key_accounts.rs` is the one rule, and every
  automatic choice goes through it: the default account of a start that names none, Auto, Swarm,
  Continuity's moves, a usage limit, an account that was turned off, delegated agents, the accounts
  Overseer offers, Overseer's own chat and the replacement of a removed default. The sign-in is
  read again right before a choice. The owner can still pick the account when starting an agent,
  for Overseer's chat, or on an agent's limit card. New Agent remembers the account the owner last
  picked, a key account too, and shows it before the start.
- **Signing out and removing.** Both run `claude auth logout` for that account, which removes the
  key from the Keychain. The key itself stays valid in the Anthropic Console until it is deleted
  there.
- **Not covered.** A key the owner already has can't be typed in: Claude Code's own sign-in only
  makes a new one.

## API keys for OpenCode accounts (AC-345)

**Set aside by the owner:** OpenCode is for local models only for now. OpenCode in Overseer runs local models only, so nothing below is built on main;
the design is kept for if the owner brings it back (draft pull request #681).

The owner: OpenCode should work with a securely entered API key, following
OpenCode's own standard, including a custom OpenAI-compatible endpoint. Gemini API-key accounts
were dropped; a Gemini key is used through OpenCode instead.

- **Where it is typed.** Only in a masked field of Overseer's own window (Add Account… → OpenCode,
  or Add API Key…), never in an agent's chat or a terminal. The provider comes from OpenCode's own
  list (its models.dev cache), limited to providers whose only credential is a key, Google first;
  or "Custom OpenAI-compatible endpoint…" with a name, base URL (https, or http on this Mac) and
  model ids.
- **Where it is kept.** OpenCode's own credential store for that account:
  `<account>/data/opencode/auth.json` (the account's `XDG_DATA_HOME`), mode 0600 in a 0700 folder,
  as `{"<provider>": {"type": "api", "key": "…"}}`, which is what `opencode auth login` writes and
  what OpenCode 1.15.13 reads by itself. A custom endpoint is an `@ai-sdk/openai-compatible`
  provider in the account's own `opencode.json` (no key there), its key in `auth.json` under the
  same id. Not the macOS Keychain: OpenCode cannot read it, so Overseer would have to hand the key
  over in an environment variable (`OPENCODE_AUTH_CONTENT` or `GOOGLE_API_KEY`), which every shell
  the agent opens would inherit.
- **Where it never is.** The key crosses the daemon's protocol once (`account.api_key.set`, a
  Mac-only method the phone and Overseer's own tools cannot call) and is never in a reply, event,
  log, the database, the launch's environment or command line, or another account. Every stored key
  is scrubbed by exact value from what Overseer stores or shows, and from a finished run's raw
  output on disk, since an agent can read its own account's store.
- **Removing.** Remove API Key… deletes one provider's key (and its custom endpoint); removing the
  account deletes its folder and so its store.
