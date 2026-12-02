#!/usr/bin/env node
// Git hook fixture harness (AC-329). It never calls a model or reads credentials: it runs a few
// git commands in its working folder, the way an agent would, and records what git did.
// The capture goes to $GIT_HOOKS_CAPTURE as one JSON line per launch.
const fs = require('fs');
const { spawnSync } = require('child_process');
if (process.argv.includes('--version')) {
  console.log('git-hooks-fixture 0.1 (not an installed native harness)');
  process.exit(0);
}
// OpenCode's resolved configuration (`debug config`, the shape OpenCode 1.15.13 prints): a local
// default model, read before an OpenCode turn that names none. No git commands run for it.
if (process.argv[2] === 'debug' && process.argv[3] === 'config') {
  console.log(JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'ollama/fixture-local', agent: {}, mode: {}, plugin: [], command: {}, username: 'user' }, null, 2));
  process.exit(0);
}
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { encoding: 'utf8', cwd });
  return { args, status: r.status, stderr: (r.stderr || '').slice(0, 4000) };
};
/** The agent's git commands in `cwd`, recorded as one capture line. */
const work = cwd => {
  const steps = [];
  fs.writeFileSync(require('path').join(cwd, 'fixture-one.txt'), 'one\n');
  steps.push(git(cwd, 'add', 'fixture-one.txt'));
  steps.push({ name: 'attributed', ...git(cwd, 'commit', '-q', '-m', 'feat: add one\n\nAdds one.\n\nCo-Authored-By: Claude <noreply@anthropic.com>') });
  steps.push({ name: 'clean', ...git(cwd, 'commit', '-q', '-m', 'feat: add one\n\nAdds the first fixture file.') });
  steps.push({ name: 'tool-branch', ...git(cwd, 'branch', `claude/try-this-${process.pid}`) });
  steps.push({ name: 'plain-branch', ...git(cwd, 'branch', `fix/try-this-${process.pid}`) });
  const hooks = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], { encoding: 'utf8', cwd }).stdout.trim();
  fs.appendFileSync(process.env.GIT_HOOKS_CAPTURE, JSON.stringify({
    argv: process.argv.slice(2), cwd, steps,
    git_config_parameters: process.env.GIT_CONFIG_PARAMETERS || null, hooks_path: hooks,
    env_names: Object.keys(process.env).sort(),
  }) + '\n');
};
if (process.argv[2] === 'app-server') {
  // Codex: its app server (app-server-transport.js), running the commands in the thread's folder.
  require('./app-server-transport').serve(process.argv, out => {
    let thread = 'git-hooks-thread', cwd = process.cwd();
    return { close() {}, onLine(line) {
      const m = JSON.parse(line);
      if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'git-hooks-fixture' } });
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        if (m.params?.cwd) cwd = m.params.cwd;
        out({ id: m.id, result: { thread: { id: thread } } });
        out({ method: 'thread/started', params: { thread: { id: thread } } });
      } else if (m.method === 'turn/start') {
        const turn = `git-hooks-turn-${Date.now()}`;
        out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
        out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
        work(cwd);
        out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: `msg-${turn}`, text: 'done' } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      } else if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
    } };
  });
  return;
}
work(process.cwd());
if (process.argv.includes('-p')) {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'git-hooks-fixture', model: 'fixture' }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'git-hooks-fixture' }));
} else {
  console.log('done');
}
process.exit(0);
