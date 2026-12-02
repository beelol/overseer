#!/bin/sh
# SYNTHETIC Codex CLI fixture for Swarm launch tests. No provider is called.
while [ "$1" = "--disable" ]; do
  shift 2
done
case "$1" in
  --version)
    echo 'codex-cli 0.163.0'
    ;;
  --help)
    printf '%s\n' 'Usage: codex [OPTIONS]' '  -c, --config <key=value>' '      --disable <FEATURE>'
    ;;
  app-server)
    exec node "$(dirname "$0")/codex-app-fixture.js" "$@"
    ;;
  exec)
    printf '{"type":"thread.started","thread_id":"swarm-codex-%s"}\n' "$$"
    printf '%s\n' '{"type":"turn.started"}'
    printf '%s\n' '{"type":"item.completed","item":{"id":"director","type":"agent_message","text":"fixture director started"}}'
    printf '%s\n' '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
    ;;
  *) exit 2 ;;
esac
