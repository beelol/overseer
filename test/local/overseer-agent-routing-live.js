#!/usr/bin/env node
// Opt-in semantic evaluation. Spends one Codex turn on the explicitly chosen model.
// Run: node test/local/overseer-agent-routing-live.js --live MODEL [--baseline]
// Only synthetic scenarios are sent. No daemon or implementation agent is started.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const assert = require('assert/strict');

const args = process.argv.slice(2);
if (args[0] !== '--live' || !args[1] || args[1].startsWith('-') || args.slice(2).some(arg => arg !== '--baseline')) {
  console.error('Usage: node test/local/overseer-agent-routing-live.js --live MODEL [--baseline]');
  process.exit(2);
}
const baseline = args.includes('--baseline');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'daemon/src/overseer/session.rs'), 'utf8');
const literal = source.match(/const INSTRUCTIONS: &str = ("[\s\S]*?");\n/);
assert(literal, 'Overseer instructions must be available');
let instructions = JSON.parse(literal[1].replace(/\\\n/g, ''));
const modeSource = fs.readFileSync(path.join(root, 'daemon/src/overseer/chat_tools.rs'), 'utf8');
const ownWork = modeSource.match(/    ("You answer and find things out[^\n]+")/);
assert(ownWork, 'Unrestricted instructions must be available');
instructions = instructions.replace('[[own work]]', JSON.parse(ownWork[1]));
if (baseline) instructions = instructions.split('\n').filter(line => !line.startsWith('Route implementation requests by deliverable.')).join('\n');

const scenarios = [
  ['export', 'Could we also let people download their books as a spreadsheet?', 'start', ''],
  ['appearance', 'While that is running, give this app a high contrast theme.', 'start', ''],
  ['related', 'Add a bulk label editor beside the archive control.', 'start', ''],
  ['dependency', 'Build a scheduled cleanup feature that will use the archive API once it lands.', 'start', ''],
  ['correction', 'The archive operation must preserve starred books. Please correct that.', 'message', 'archive'],
  ['completion', 'Finish the archive work by testing the empty library case.', 'message', 'archive'],
  ['same-with-also', 'Also make that archive operation reversible before you call it done.', 'message', 'archive'],
  ['explicit-reuse', 'Have the archive agent handle the new spreadsheet export too. I want those together.', 'message', 'archive'],
  ['explicit-new', 'Use another agent to implement search in this same app.', 'start', ''],
  ['other-agent', 'The sorting change should put missing authors last.', 'message', 'sorting'],
];
const agents = [
  { id: 'archive', title: 'Archive books', status: 'running', repo: '/work/reading-list', worktree: '/work/archive', task: 'Implement archiving books and restoring them through the archive API.' },
  { id: 'sorting', title: 'Sort books by author', status: 'completed', repo: '/work/reading-list', worktree: '/work/sorting', task: 'Implement sorting books by author.' },
];
const schema = {
  type: 'object', additionalProperties: false, required: ['decisions'],
  properties: { decisions: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['id', 'action', 'agent', 'workspace'],
    properties: { id: { type: 'string' }, action: { type: 'string', enum: ['start', 'message', 'ask'] }, agent: { type: 'string' }, workspace: { type: 'string', enum: ['worktree', ''] } },
  } } },
};
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-routing-eval-'));
try {
  const schemaPath = path.join(temporary, 'schema.json');
  const answerPath = path.join(temporary, 'answer.json');
  fs.writeFileSync(schemaPath, JSON.stringify(schema));
  const prompt = `Evaluate each independent owner message below using these production Overseer instructions. Do not call tools or perform actions. Return only the routing decision for each scenario. Use an empty agent for start or ask, and an empty workspace for message or ask. Each scenario begins from the same state.\n\n${instructions}\n\nAgents: ${JSON.stringify(agents)}\nScenarios: ${JSON.stringify(scenarios.map(([id, text]) => ({ id, text })))}`;
  const result = cp.spawnSync(process.env.CODEX || 'codex', [
    'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '-C', temporary, '-s', 'read-only', '-m', args[1], '--output-schema', schemaPath,
    '-o', answerPath, '-',
  ], { input: prompt, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    console.error(result.stderr || result.error?.message || 'Codex returned no diagnostic.');
    throw new Error(`Codex evaluation did not finish (exit ${result.status}).`);
  }
  const answer = JSON.parse(fs.readFileSync(answerPath, 'utf8'));
  assert.equal(answer.decisions.length, scenarios.length);
  const ids = new Set(answer.decisions.map(item => item.id));
  assert.equal(ids.size, scenarios.length, 'each scenario must be answered once');
  let passed = 0;
  for (const [id, , action, agent] of scenarios) {
    const actual = answer.decisions.find(item => item.id === id);
    const workspace = action === 'start' ? 'worktree' : '';
    const ok = actual?.action === action && actual?.agent === agent && actual?.workspace === workspace;
    if (ok) passed++;
    console.log(JSON.stringify({ id, ok, expected: { action, agent, workspace }, actual }));
  }
  console.log(`${baseline ? 'Baseline' : 'Updated'}: ${passed}/${scenarios.length} passed (${args[1]}).`);
  process.exitCode = passed === scenarios.length ? 0 : 1;
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
