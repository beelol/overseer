process.env.OVERSEER_TEST_RUN = 'unit-ac-coverage-' + process.pid;
// scripts/ac-coverage.js: criterion names in test sources map to gate stages, and a run's results say
// which criteria it covered (a flaky stage still covers; a failed one does not).
const assert = require('assert'), path = require('path');
const cov = require('../../scripts/ac-coverage');
assert.deepStrictEqual([...cov.mentions('AC-264, AC79 and AC80/49; STANDALONE-AC-15, ST-09 and MODHOOK-AC-3')].sort(),
  ['AC-264', 'AC-49', 'AC-79', 'AC-80', 'MODHOOK-AC-03', 'STANDALONE-AC-09', 'STANDALONE-AC-15'].sort());
const root = path.resolve(__dirname, '../..');
const rows = cov.map(root), s = cov.summary(rows);
assert.ok(s.total >= 300 && s.gate > 0 && s.total === s.gate + s.ownerOnly + s.notInGate, JSON.stringify(s));
assert.ok(rows.every(r => r.status === 'gate' ? r.stages.length > 0 : !!r.reason), 'every criterion has its stages or its reason');
const one = rows.find(r => r.status === 'gate' && r.stages.length === 1);
const pass = cov.report({ root, results: [{ name: one.stages[0], ok: false, flaky: true }], flaky: [one.stages[0]] });
assert.match(pass, new RegExp(`This run covered \\d+ \\(some through a flaky stage\\): .*\\b${one.id}\\b`));
const fail = cov.report({ root, results: [{ name: one.stages[0], ok: false }] });
assert.match(fail, new RegExp(`a stage naming them failed: .*\\b${one.id}\\b`));
require('fs').rmSync(path.join(root, '.test-all-logs', process.env.OVERSEER_TEST_RUN), { recursive: true, force: true });
console.log('ac-coverage: 3 of 3 passed');
