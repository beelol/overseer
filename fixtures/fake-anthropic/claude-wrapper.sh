#!/bin/sh
# Test-only stand-in for OVERSEER_CLAUDE_PATH: runs the REAL Claude Code CLI against the synthetic
# Messages API (fixtures/fake-anthropic/server.js) with a throwaway config folder and a fake key,
# so no account is read and no paid turn is possible. Needs FAKE_CLAUDE_BIN (the real CLI),
# FAKE_CLAUDE_URL (the fake API) and FAKE_CLAUDE_CONFIG (an empty private folder).
[ "$1" = "--version" ] && exec "$FAKE_CLAUDE_BIN" --version
exec env -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY \
  CLAUDE_CONFIG_DIR="$FAKE_CLAUDE_CONFIG" ANTHROPIC_BASE_URL="$FAKE_CLAUDE_URL" \
  ANTHROPIC_API_KEY=sk-ant-fake-not-a-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 "$FAKE_CLAUDE_BIN" "$@"
