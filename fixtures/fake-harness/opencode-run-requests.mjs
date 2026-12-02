#!/usr/bin/env node
// Synthetic `opencode run --format json` (AC-337): what OpenCode 1.15 does when a permission is
// left at "ask" (it prints `! permission requested: …; auto-rejecting` and goes on), and which
// question rule it was given. No model, account, network or owner config is used.
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.15.13-requests-fixture'); process.exit(0); }
if (args[0] === 'debug' && args[1] === 'config') {
  // The account's resolved configuration names a local default model (the shape OpenCode 1.15.13
  // prints for `debug config`, src/config/config.ts), under Overseer's inline configuration.
  const inline = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
  process.stdout.write(JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'ollama/fixture-local',
    agent: {}, mode: {}, plugin: [], command: {}, ...inline, username: 'user' }, null, 2) + '\n');
  process.exit(0);
}
if (args[0] !== 'run') { console.error('fixture supports opencode run only'); process.exit(2); }
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
const sessionID = 'ses_requests_fixture';
console.log(JSON.stringify({ sessionID, type: 'step_start', part: { type: 'step-start' } }));
// OpenCode's own warning line, coloured as it prints it.
process.stderr.write('\u001b[93m\u001b[1m! \u001b[0mpermission requested: bash (git push origin main); auto-rejecting\n');
console.log(JSON.stringify({ sessionID, type: 'text', part: { type: 'text', text: `question rule: ${config.permission?.question ?? 'none'}` } }));
console.log(JSON.stringify({ sessionID, type: 'step_finish', part: { type: 'step-finish', reason: 'stop', cost: 0, tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } }));
