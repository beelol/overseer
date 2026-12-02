// G5: "Open a Claude Code or Codex session…". The picker lists the daemon's sessions newest first
// with their title or first prompt, when, how many messages, the folder and branch, says which
// folders it read on this Mac, offers Local first and a worktree only in a Git repository, and
// opens the one picked as an agent through harness.session.open.
const assert = require('node:assert/strict');
const { openHarnessSession, pickerItems, modeItems, placeholder, readLine, ago } = require('../../extension/src/harness-sessions');

const HOME = '/Users/me', NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const session = (over = {}) => ({ harness: 'claude', session_id: 's-1', cwd: '/Users/me/app', branch: 'main', title: 'Fix the login bug', first_prompt: 'the login form drops the password\nmore', last_activity_ms: NOW - 2 * 3600e3, messages: 12, messages_capped: false, profile_id: 'system-claude', profile_name: 'Claude (desktop)', account_kind: 'desktop', git: true, exists: true, ...over });
const result = { folders: ['/Users/me/app'], read: [{ harness: 'claude', folder: '/Users/me/.claude/projects' }, { harness: 'codex', folder: '/Users/me/.codex/sessions' }],
  sessions: [session(), session({ harness: 'codex', session_id: 'c-1', title: 'how many commits?', first_prompt: 'how many commits?', last_activity_ms: NOW - 3 * 86400e3, messages: 2, branch: null, profile_id: 'system-codex' }),
    session({ session_id: 's-2', title: 'old', first_prompt: 'old', last_activity_ms: NOW - 40 * 86400e3, messages: 300, messages_capped: true, git: false, profile_id: 'p-work', profile_name: 'Work Claude', account_kind: 'overseer' })] };

// Rows: the daemon's order (newest first), title, harness and when, then the first prompt, count, folder, branch.
const items = pickerItems(result, { now: NOW, home: HOME });
assert.deepEqual(items.map(i => i.session.session_id), ['s-1', 'c-1', 's-2']);
assert.equal(items[0].label, '$(sparkle) Fix the login bug');
assert.equal(items[0].description, 'Claude Code · 2 h ago');
assert.equal(items[0].detail, '“the login form drops the password” · 12 messages · ~/app · main · Claude Code desktop login', 'with two Claude Code accounts, each row names its account');
assert.equal(items[1].label, '$(terminal) how many commits?');
assert.equal(items[1].description, 'Codex · 3 days ago');
assert.equal(items[1].detail, '2 messages · ~/app', 'a title that is the first prompt is not repeated; the only Codex account (a desktop login) is not named');
assert.match(items[2].detail, /^Not in a Git repository, so it cannot be opened here · 300\+ messages · ~\/app · main · Work Claude$/, 'a count read only in part is "at least"; another account is named');
assert.equal(items[2].description, 'Claude Code · 2026-10-05');

// It says which folders it read, on this Mac.
assert.equal(readLine(result, HOME), 'Read on this Mac from ~/.claude/projects and ~/.codex/sessions; nothing leaves it.');
assert.equal(placeholder(result, HOME), 'Sessions in ~/app, newest first. Read on this Mac from ~/.claude/projects and ~/.codex/sessions; nothing leaves it.');
// The daemon's account order is not fixed; the line always names Claude Code's folder first.
assert.equal(readLine({ ...result, read: [...result.read].reverse() }, HOME), readLine(result, HOME), 'folder order does not depend on account order');
assert.equal(ago(NOW - 30e3, NOW), 'just now');
assert.equal(ago(NOW - 5 * 60e3, NOW), '5 min ago');
assert.equal(ago(NOW - 86400e3, NOW), 'yesterday');

// Local first, as `claude --resume` continues; a worktree only in a Git repository, with what it means.
const modes = modeItems(session(), HOME);
assert.deepEqual(modes.map(m => m.mode), ['current', 'worktree']);
assert.equal(modes[0].description, '~/app');
assert.match(modes[1].detail, /only in its own folder, so in a worktree the new session is given the conversation so far/);
assert.match(modeItems(session({ harness: 'codex' }), HOME)[1].detail, /resumes the session by its id/);
assert.deepEqual(modeItems(session({ git: false }), HOME).map(m => m.mode), ['current']);

(async () => {
  // The flow: list the open folders, pick, choose where, open, select the new agent.
  const calls = [], picks = [], selected = [];
  const client = { request: async (method, params) => { calls.push([method, params]); return method === 'harness.sessions' ? result : { run: { id: 'r-new' } }; } };
  const model = { refresh: async () => { calls.push(['refresh']); } };
  let answer = 0;
  const pick = async (list, options) => { picks.push({ list, options }); return answer++ === 0 ? list[1] : list.find(i => i.mode === 'worktree'); };
  const made = await openHarnessSession({ client, model, folders: ['/Users/me/app'], pick, chooseFolder: async () => assert.fail('folders are open'), info: () => assert.fail('no message'), selectRun: id => selected.push(id), home: HOME });
  assert.equal(made.run.id, 'r-new');
  assert.deepEqual(calls[0], ['harness.sessions', { folders: ['/Users/me/app'] }]);
  assert.equal(picks[0].options.title, 'Open a Claude Code or Codex session');
  assert.match(picks[0].options.placeHolder, /nothing leaves it/);
  assert.equal(picks[1].options.title, 'Continue “how many commits?” where?');
  assert.deepEqual(calls[1], ['harness.session.open', { harness: 'codex', profile_id: 'system-codex', session_id: 'c-1', workspace_mode: 'worktree' }]);
  assert.deepEqual(calls[2], ['refresh']);
  assert.deepEqual(selected, ['r-new']);

  // No folder open: you choose one. Nothing found: it says where it looked. Cancel: nothing opens.
  const said = [];
  const empty = { request: async (method, params) => ({ folders: params.folders, read: result.read, sessions: [] }) };
  assert.equal(await openHarnessSession({ client: empty, model, folders: [], pick, chooseFolder: async () => '/Users/me/other', info: t => said.push(t), selectRun: () => assert.fail(), home: HOME }), undefined);
  assert.deepEqual(said, ['No Claude Code or Codex sessions in ~/other. Read on this Mac from ~/.claude/projects and ~/.codex/sessions; nothing leaves it.']);
  assert.equal(await openHarnessSession({ client, model, folders: [], pick, chooseFolder: async () => undefined, info: () => {}, selectRun: () => assert.fail(), home: HOME }), undefined);
  const opened = [];
  const cancel = { request: async (method, params) => { opened.push(method); return result; } };
  assert.equal(await openHarnessSession({ client: cancel, model, folders: ['/Users/me/app'], pick: async () => undefined, chooseFolder: async () => undefined, info: () => {}, selectRun: () => assert.fail(), home: HOME }), undefined);
  assert.deepEqual(opened, ['harness.sessions'], 'cancelling the picker opens nothing');
  // A session outside a Git repository is not opened.
  await assert.rejects(openHarnessSession({ client: cancel, model, folders: ['/Users/me/app'], pick: async list => list[2], chooseFolder: async () => undefined, info: () => {}, selectRun: () => assert.fail(), home: HOME }), /not in a Git repository/);
  console.log('harness sessions picker: ok');
})().catch(error => { console.error(error); process.exit(1); });
