'use strict';
const cp = require('child_process');
const CONTEXT = 'overseer/local-verification';
class VerificationError extends Error {
  constructor(message, code = 'verification_unavailable') { super(message); this.code = code; }
}
function command(program, args, cwd, env = process.env) {
  try { return cp.execFileSync(program, args, { cwd, env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw new VerificationError('verification command unavailable'); }
}
function githubRepository(repo, git = 'git') {
  const remote = command(git, ['config', '--get', 'remote.origin.url'], repo).replace(/^git@github\.com:/, 'https://github.com/');
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(remote);
  if (!match) throw new VerificationError('deployment verification requires a GitHub origin repository');
  return match[1] + '/' + match[2];
}
function fetchMain(repo, git = 'git') {
  const shallow = command(git, ['rev-parse', '--is-shallow-repository'], repo) === 'true';
  const args = ['fetch', '--no-tags', ...(shallow ? ['--depth=1'] : []), 'origin', 'main'];
  try { command(git, args, repo, { ...process.env, GIT_TERMINAL_PROMPT: '0' }); }
  catch { throw new VerificationError('could not fetch origin/main', 'main_fetch_failed'); }
}
function verifyMain({ repo, commit, githubRepo, context = CONTEXT, git = 'git', gh = 'gh' }) {
  if (!/^[a-f0-9]{40}$/.test(commit || '')) throw new VerificationError('invalid deployment commit');
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(githubRepo || '') || githubRepo.split('/').some(part => part === '.' || part === '..')) throw new VerificationError('invalid verification repository');
  if (context !== CONTEXT) throw new VerificationError('invalid verification context');
  fetchMain(repo, git);
  if (command(git, ['rev-parse', '--verify', 'refs/remotes/origin/main'], repo) !== commit) throw new VerificationError('main changed before deployment', 'main_changed');
  let value;
  try { value = JSON.parse(command(gh, ['api', `repos/${githubRepo}/commits/${commit}/status?per_page=100`], repo)); }
  catch (error) { if (error instanceof VerificationError) throw error; throw new VerificationError('invalid deployment verification JSON'); }
  if (!value || !Array.isArray(value.statuses) || typeof value.sha !== 'string') throw new VerificationError('invalid deployment verification metadata');
  if (value.sha !== commit) throw new VerificationError('verification commit mismatch');
  const statuses = value.statuses.filter(status => status?.context === context);
  if (!statuses.length) throw new VerificationError('deployment verification missing', 'verification_missing');
  if (statuses.some(status => !Number.isSafeInteger(status.id) || status.id < 1 || !['success', 'pending', 'failure', 'error'].includes(status.state))) throw new VerificationError('invalid deployment verification status');
  const latest = statuses.reduce((a, b) => a.id > b.id ? a : b);
  if (latest.state !== 'success') throw new VerificationError(`deployment verification ${latest.state}`, `verification_${latest.state}`);
  return { commit, context, status_id: latest.id, state: latest.state, evidence_url: typeof latest.target_url === 'string' ? latest.target_url : null, creator: latest.creator?.login || null, checked_at: new Date().toISOString() };
}
module.exports = { fetchMain, verifyMain, VerificationError, CONTEXT, githubRepository };
