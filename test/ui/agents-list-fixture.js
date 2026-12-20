'use strict';
// The agents the Hierarchy's design review and click-path audit are drawn from, in two repositories,
// with the Claude Code fixture only (no paid turn) on two synthetic accounts: two need you, three
// finished and wait for review (one failed, one with native children), two are at work, one finished
// and was reviewed, one was stopped and reviewed. Two of them report their account's usage limits as
// Claude Code does (its rate_limit_event): this computer's sign-in 12% of 5 hours and 40% of the week,
// Personal 39% of the week; the one on Personal is archived afterwards, so it is not in the list.
const fs = require('fs'), path = require('path');
const { makeRepo, delay, until, repoRoot } = require('./harness');

const AGENTS = [
  { key: 'ask', repo: 'web-app', title: 'Fix the login redirect', mode: 'permission', status: /waiting_for_user/ },
  { key: 'rate', repo: 'api-server', title: 'Rate-limit the login endpoint', mode: 'permission', status: /waiting_for_user/, account: 'personal' },
  { key: 'dark', repo: 'web-app', title: 'Add a dark mode toggle', mode: 'gated-slow', status: /running/ },
  { key: 'slow', repo: 'api-server', title: 'Profile the slow queries', mode: 'gated-slow', status: /running/, account: 'personal' },
  { key: 'docs', repo: 'web-app', title: 'Update the README badges', mode: 'showcase', status: /completed/ },
  { key: 'split', repo: 'web-app', title: 'Split the settings page', mode: 'nested', status: /completed/ },
  { key: 'mig', repo: 'api-server', title: 'Write the users migration', mode: 'failed-reason', status: /failed/, account: 'personal' },
  { key: 'cookie', repo: 'web-app', title: 'Refactor the session cookie', mode: 'limits-low', status: /completed/, reviewed: true },
  { key: 'deps', repo: 'api-server', title: 'Bump the dependencies', mode: 'gated-slow', status: /running/, stop: true, reviewed: true },
  { key: 'meter', repo: 'api-server', title: 'Read the account limits', mode: 'limits-weekly', status: /completed/, account: 'personal', archive: true },
];

/** Before the launch: the repositories, this computer's synthetic Claude sign-in, and the launch env. */
function prepare(s) {
  const modeFile = path.join(s.root, 'claude-mode');
  const sys = path.join(s.root, 'desktop-home');
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(sys, '.claude/fixture-account.json'), JSON.stringify({ email: 'samuel@work.example', plan: 'max' }));
  fs.writeFileSync(modeFile, 'echo');
  const repos = { 'web-app': makeRepo(path.join(s.root, 'web-app'), { dirty: false }), 'api-server': makeRepo(path.join(s.root, 'api-server'), { dirty: false }) };
  const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
    OVERSEER_TEST_SYSTEM_HOME: sys, CLAUDE_FIXTURE_MODE_FILE: modeFile, FIXTURE_SLOW_MS: '1500', FIXTURE_SLOW_GATE_MS: '1800000',
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_SLOW_MS,FIXTURE_SLOW_GATE_MS', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' };
  return { modeFile, repos, env };
}

/** After the launch: the named account, then the agents, each in its state; returns their run ids. */
async function start(s, cdp, { modeFile, repos }) {
  const personal = s.ctl('account.create', { provider: 'anthropic', name: 'Personal' }).account;
  fs.writeFileSync(path.join(personal.home, 'claude', 'fixture-account.json'), JSON.stringify({ email: 'ana.silva@personal.example', plan: 'pro' }));
  const run = id => s.ctl('state').runs.find(r => r.id === id);
  const waitStatus = (id, re, ms = 60000) => until(() => run(id)?.status, st => re.test(st || ''), ms, 250);
  const ids = {};
  for (const a of AGENTS) {
    fs.writeFileSync(modeFile, a.mode);
    ids[a.key] = s.ctl('task.create', { repo: repos[a.repo], harness: 'claude', profile_id: a.account === 'personal' ? personal.id : 'system-claude', prompt: a.title, title: a.title }).run.id;
    await waitStatus(ids[a.key], a.status);
    // The fixture reads its mode when it starts: the next agent's mode is written only after.
    await delay(600);
    if (a.stop) { s.ctl('run.interrupt', { run_id: ids[a.key] }); await waitStatus(ids[a.key], /interrupted/); }
    if (a.archive) s.ctl('task.archive', { task_id: s.ctl('state').runs.find(r => r.id === ids[a.key]).task_id, archived: true });
  }
  s.ctl('review.seen', { marks: Object.fromEntries(AGENTS.filter(a => a.reviewed).map(a => [ids[a.key], Date.now()])) });
  await cdp.command('Overseer: Refresh Account Status');
  const labels = await until(() => Object.fromEntries(s.ctl('state').profiles.map(p => [p.id, p.account?.label])), l => /@work\.example/.test(l['system-claude'] || '') && /@personal\.example/.test(l[personal.id] || ''), 20000, 250);
  const states = AGENTS.map(a => [a.title, run(ids[a.key])?.status]);
  const ok = AGENTS.every(a => (a.stop ? /interrupted/ : a.status).test(run(ids[a.key])?.status || '')) && /@personal/.test(labels[personal.id] || '');
  return { ids, personal, run, waitStatus, states, labels, ok };
}

module.exports = { AGENTS, prepare, start };
