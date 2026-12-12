#!/bin/sh
# Test-only stand-in for OVERSEER_CLAUDE_PATH: runs the REAL Claude Code CLI against the synthetic
# Messages API (fixtures/fake-anthropic/server.js) with a throwaway config folder and a fake key,
# so no account is read and no paid turn is possible. Needs FAKE_CLAUDE_BIN (the real CLI),
# FAKE_CLAUDE_URL (the fake API) and FAKE_CLAUDE_CONFIG (an empty private folder). With
# FAKE_CLAUDE_CONFIG=from-launch it keeps the config folder Overseer chose, only inside
# FAKE_CLAUDE_ROOT (the test's own folder).
[ "$1" = "--version" ] && exec "$FAKE_CLAUDE_BIN" --version
config="$FAKE_CLAUDE_CONFIG"
if [ "$config" = "from-launch" ]; then
  case "$CLAUDE_CONFIG_DIR" in
    "$FAKE_CLAUDE_ROOT"/*) config="$CLAUDE_CONFIG_DIR" ;;
    *) echo "claude-wrapper: config folder outside the test" >&2; exit 3 ;;
  esac
  [ -n "$FAKE_CLAUDE_ROOT" ] || exit 3
fi
exec env -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u CLAUDE_SECURESTORAGE_CONFIG_DIR \
  CLAUDE_CONFIG_DIR="$config" ANTHROPIC_BASE_URL="$FAKE_CLAUDE_URL" \
  ANTHROPIC_API_KEY=sk-ant-fake-not-a-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 "$FAKE_CLAUDE_BIN" "$@"
