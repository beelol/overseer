# Overseer Dev (README "How Overseer runs"): `just dev` in any checkout opens that checkout's own
# Overseer Dev ("Overseer Dev ! NAME") paired with its own dev daemon, beside the installed Overseer,
# which keeps running untouched.

repo := `git rev-parse --path-format=absolute --git-common-dir | xargs dirname`
live := repo / ".claude/worktrees/live"
dev_root := env_var("HOME") / "Applications/standalone-overseer-next"
inputs := env_var("HOME") / ".cache/overseer-closeout/inputs"

# This checkout's Overseer Dev and dev daemon, as a pair: quitting the app stops the daemon. Run it
# again here and the daemon restarts on the latest code and the open window comes forward.
dev:
    node scripts/dev-app

# Rebuild the Overseer Dev app every checkout's copy is made from (native or bootstrap changes only;
# extension changes hot-reload on their own). Quit the copy opened from the Dock first; open
# just dev pairs pick the rebuild up the next time they open.
dev-rebuild vsix=`ls -t ~/.cache/overseer-closeout/inputs/overseer-*.vsix | head -1`:
    @! pgrep -f "standalone-overseer-next/[O]verseer Dev.app/Contents/MacOS" >/dev/null || { echo "Quit Overseer Dev first."; exit 1; }
    node scripts/standalone build --root "{{dev_root}}" --archive "{{inputs}}/VSCodium-darwin-arm64-1.143.17183.zip" --vsix "{{vsix}}" --connection shared --distribution development --dev-extension "{{live}}/extension"
