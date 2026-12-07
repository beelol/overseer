# Claude Code's own account record

`oauth-account-2.1.311.json` is the `oauthAccount` record Claude Code 2.1.311 saves in its
`.claude.json` (in `CLAUDE_CONFIG_DIR`, or the home folder for the computer's own sign-in): every
key and value type as Claude Code writes them, read from a signed-in account's file.
The ids, email, names and dates are replaced; the enumerated values (`billingType`,
`organizationType`, `organizationRole`, `organizationRateLimitTier`) and `planDisplayName` are as
Claude Code wrote them for an account on its Ultra plan, whose `claude auth status --json` says
`"subscriptionType": "max"`. Overseer reads only `planDisplayName` from it.

`auth-status-signed-out-2.1.332.json` is what `claude auth status --json` (and `claude auth status`)
printed with Claude Code 2.1.332 on a Mac whose login had expired, exiting 1; the home folder in
its paths is replaced. Its `.claude.json` still held the expired account's `oauthAccount` record:
only `loggedIn` says it is signed out.
