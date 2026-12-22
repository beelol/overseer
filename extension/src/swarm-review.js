// Review only commits in the daemon's current completion record. The renderer
// identifies a receipt. It cannot choose a repository or a base revision.
const { execFile } = require('node:child_process');
const path = require('node:path');
const execute = require('node:util').promisify(execFile);
const objectId = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

async function receipt(client, id, commit) {
  if (typeof id !== 'string' || !id || !objectId(commit)) throw Error('Invalid review.');
  const run = await client.request('swarm.get', { id });
  const { valid, integrated, review } = run?.completion || {};
  if (run?.id !== id || run.status !== 'completed' || valid !== true || integrated !== true
      || review?.commit !== commit || !objectId(review.base_commit)
      || typeof review.repo_root !== 'string' || !path.isAbsolute(review.repo_root)
      || !run.repositories?.some(r => r.repo_root === review.repo_root && r.source_commit === review.base_commit)) {
    throw Error('The completed change is unavailable.');
  }
  return { cwd: review.repo_root, base: review.base_commit };
}

async function review(client, id, commit) {
  const { cwd, base } = await receipt(client, id, commit);
  const { stdout } = await execute('git', [
    '--no-replace-objects', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--no-renames', '--ignore-submodules=none', '--submodule=short',
    base + '^{commit}', commit + '^{commit}', '--',
  ], {
    cwd, timeout: 8000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: require('node:os').devNull,
      GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  });
  const latest = await receipt(client, id, commit);
  if (latest.cwd !== cwd || latest.base !== base) throw Error('The review changed.');
  return { commit, diff: stdout || 'There are no file differences from the starting revision.' };
}

module.exports = { review };
