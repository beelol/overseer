// Where a new agent works, in the Claude and Codex apps' words (Local or Worktree), one choice per
// agent, the repository's last choice remembered. Worktree is the default, as in both apps. The
// composer, the full form, the step-by-step start and Overseer's start cards use these words.
// (UMD: `require` in Node, `window.OverseerWorkspaceChoice` in a webview.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerWorkspaceChoice = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const CHOICES = {
    worktree: { mode: 'worktree', label: 'Worktree', icon: 'git-branch', detail: 'Its own branch and folder; your checkout is untouched' },
    current: { mode: 'current', label: 'Local', icon: 'repo', detail: 'Works in your checkout; your work there is kept' },
  };
  const ORDER = ['worktree', 'current'];
  const MAX_REPOS = 50;
  /** `current` (Local) or `worktree`; anything else is a worktree. */
  const normal = mode => (mode === 'current' || mode === 'local' ? 'current' : 'worktree');
  const choice = mode => CHOICES[normal(mode)];
  /** The repository's last choice, else a worktree. */
  function forRepo(defaults, repo) {
    const saved = defaults && defaults.modeByRepo && repo ? defaults.modeByRepo[repo] : undefined;
    return saved ? normal(saved) : 'worktree';
  }
  /** The remembered choices with `repo`'s set to `mode` (most recent first, at most 50 repositories). */
  function remember(map, repo, mode) {
    const next = {};
    if (repo) next[repo] = normal(mode);
    for (const [key, value] of Object.entries(map || {})) {
      if (Object.keys(next).length >= MAX_REPOS) break;
      if (key !== repo && typeof value === 'string') next[key] = normal(value);
    }
    return next;
  }
  /** The Worktree checkbox's tooltip: what checked and unchecked mean, with a worktree's starting point. */
  function tooltip(mode, ref) {
    return normal(mode) === 'current'
      ? "Unchecked: the agent works in the project's own folder (your checkout); your work there is kept. Check it to give the agent its own worktree."
      : `Checked: the agent gets its own worktree, a new branch and folder from ${ref || 'HEAD'}; your checkout is untouched. Uncheck it to have the agent work in the project's own folder.`;
  }
  return { CHOICES, ORDER, normal, choice, forRepo, remember, tooltip };
});
