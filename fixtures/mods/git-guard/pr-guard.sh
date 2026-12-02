# Fixture Claude Code PreToolUse hook: refuses git commands that skip hooks with --no-verify.
input=$(cat)
case $input in
  *--no-verify*) printf '%s\n' "git-guard fixture: run the command without --no-verify." >&2; exit 2 ;;
esac
exit 0
