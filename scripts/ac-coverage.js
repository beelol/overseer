#!/usr/bin/env node
'use strict';
// Which gate stage checks which criterion. Reads the criteria (docs/overseer-rfc.md AC-NN,
// docs/rfcs/standalone-vscodium.md STANDALONE-AC-NN, docs/rfcs/mods-hooks.md MODHOOK-AC-NN) and the
// gate's test sources, and maps every criterion to the scripts/test-all stages whose tests name it
// (AC-NN, ACNN, AC80/49, STANDALONE-AC-NN or ST-NN, MODHOOK-AC-NN). A criterion no gate stage names
// is listed as owner/live/device-only when its text asks for that (the owner, a real device, a paid
// or live turn, another OS, signing), otherwise as not in the gate. Criteria text is never changed.
//
//   node scripts/ac-coverage.js          print the summary
//   node scripts/ac-coverage.js --write  regenerate docs/gate/ac-coverage.md and .json
// scripts/test-all calls report() at the end of each run: which criteria that run covered.
const fs = require('fs'), path = require('path');

const pad = n => String(Number(n)).padStart(2, '0');
function criteria(root) {
  const out = [];
  const rfc = fs.readFileSync(path.join(root, 'docs/overseer-rfc.md'), 'utf8');
  for (const m of rfc.matchAll(/^- \[( |x)\] \*\*(AC-\d+) — (.+?)\*\*(.*)$/gm)) out.push({ id: m[2], title: m[3].replace(/\.$/, ''), checked: m[1] === 'x', text: m[3] + m[4] });
  for (const [file, prefix] of [['docs/rfcs/standalone-vscodium.md', 'STANDALONE-AC'], ['docs/rfcs/mods-hooks.md', 'MODHOOK-AC']]) {
    let doc = ''; try { doc = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    const parts = doc.split(new RegExp(`^### (?=${prefix}-\\d+)`, 'm')).slice(1);
    for (const part of parts) {
      const m = part.match(new RegExp(`^(${prefix}-\\d+) — (.+)\\n([\\s\\S]*?)(?=^#{1,3} |$(?![\\s\\S]))`, 'm'));
      if (m) out.push({ id: m[1], title: m[2].trim(), checked: null, text: m[2] + ' ' + m[3] });
    }
  }
  return out;
}

/** Every criterion id a source names. */
function mentions(text) {
  const ids = new Set();
  for (const m of text.matchAll(/\b(STANDALONE-AC-|MODHOOK-AC-|ST-|AC-?)(\d{1,3})\b((?:\/\d{1,3})*)/g)) {
    const family = m[1] === 'STANDALONE-AC-' || m[1] === 'ST-' ? 'STANDALONE-AC-' : m[1] === 'MODHOOK-AC-' ? 'MODHOOK-AC-' : 'AC-';
    for (const n of [m[2], ...m[3].split('/').filter(Boolean)]) ids.add(family + pad(n));
  }
  return ids;
}

const walk = (dir, keep, out = []) => {
  let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'target' || e.name.startsWith('.')) continue;
    const file = path.join(dir, e.name);
    if (e.isDirectory()) walk(file, keep, out); else if (keep(file)) out.push(file);
  }
  return out;
};

/** [{ stage, file, text, kind }] for every gate test source; kind says why a scenario does not run by default. */
function sources(root) {
  const read = f => fs.readFileSync(f, 'utf8');
  const list = [];
  const ui = path.join(root, 'test/ui');
  for (const f of fs.readdirSync(ui).filter(f => /^scenario-.+\.js$/.test(f))) {
    const name = f.slice(9, -3), text = read(path.join(ui, f)), first = text.split('\n')[0];
    const kind = /LIVE/.test(first) ? 'live (paid turns: --live)' : /ON SCREEN/.test(first) ? 'on screen (--only=' + name + ')' : name === 'perf' ? 'load test (--perf)' : 'gate';
    list.push({ stage: `UI ${name}`, file: f, text, kind });
  }
  // ac-coverage.js's own test names criteria only as examples.
  for (const f of fs.readdirSync(path.join(root, 'test/unit')).filter(f => f.endsWith('.js') && f !== 'run.js' && f !== 'ac-coverage.js')) list.push({ stage: 'Unit (test/unit)', file: 'test/unit/' + f, text: read(path.join(root, 'test/unit', f)), kind: 'gate' });
  for (const [file, stage] of [['test/dev/run.js', 'Dev daemons (test/dev)'], ['test/dev/guided.js', 'Guided owner tests (test/dev/guided.js)'], ['test/deploy/run.js', 'Deploy (test/deploy)'], ['test/ui/automatic-accounts.js', 'Browser UI (accounts, composer widths, Home layout and Grid filters)']]) {
    try { list.push({ stage, file, text: read(path.join(root, file)), kind: 'gate' }); } catch {}
  }
  for (const f of walk(path.join(root, 'test/browser'), f => /\.(js|json)$/.test(f))) list.push({ stage: 'Browser UI checks (test/browser)', file: path.relative(root, f), text: read(f), kind: 'gate' });
  for (const f of walk(path.join(root, 'test/scripts'), f => f.endsWith('.js'))) list.push({ stage: 'Test-all output evidence (test/scripts)', file: path.relative(root, f), text: read(f), kind: 'gate' });
  // Rust: integration tests whole; a source file only from its first #[cfg(test)] on (its tests).
  for (const dir of ['daemon', 'tui', 'protocol', 'voice']) {
    for (const f of walk(path.join(root, dir), f => f.endsWith('.rs'))) {
      const text = read(f), rel = path.relative(root, f), k = text.indexOf('#[cfg(test)]');
      const tests = /\/tests\//.test(rel) ? text : k >= 0 ? text.slice(k) : '';
      if (tests) list.push({ stage: 'Rust (cargo nextest run --workspace)', file: rel, text: tests, kind: 'gate' });
    }
  }
  const phone = [['phone/core', 'Phone core (phone/core: types, vitest)'], ['phone/model', 'Phone model (phone/model: types, vitest)']];
  for (const [dir, stage] of phone) for (const f of walk(path.join(root, dir), f => /(\.test\.[tj]sx?|\/test\/.+\.[tj]sx?)$/.test(f))) list.push({ stage, file: path.relative(root, f), text: read(f), kind: 'gate' });
  for (const f of walk(path.join(root, 'phone'), f => /(\.test\.[tj]sx?|__tests__\/.+\.[tj]sx?)$/.test(f) && !/\/phone\/(core|model)\//.test(f))) list.push({ stage: 'Phone app (phone: generated files, lint, types, jest)', file: path.relative(root, f), text: read(f), kind: 'gate' });
  return list;
}

const OWNER = [
  [/\bowner'?s? (?:own )?(?:real |actual )?(?:iPhone|phone|device)|iPhone|TestFlight|App Store|physical|real device|on a device|Android (?:phone|device)/i, 'a real phone or device'],
  [/\bLinux\b|\bWindows\b/, 'another operating system'],
  [/\bLIVE\b|\blive (?:turn|run|session|provider|model|harness|check)|paid|real (?:Claude|Codex|ChatGPT|account|login|provider)|subscription/i, 'live or paid turns on real accounts'],
  [/\bsign(?:ed|ing)\b|notari[sz]/i, 'signing or notarization'],
  [/microphone|speaker|real Mac banner|banner|Wi-?Fi|network toggle|locked/i, 'the real Mac hardware or OS prompts'],
  [/\bowner\b/i, 'the owner (an owner check)'],
];

// Criteria the gate checks by what it is rather than by a test naming them.
const MATRIX = ['accounts', 'answer-waiting', 'auto-continuity', 'auto-root', 'automatic-accounts', 'automatic-policy', 'chat', 'continuity', 'continuity-persist', 'continuity-settings', 'follow', 'follow-attribution', 'history', 'main', 'managed-agent', 'mods', 'mods-compare', 'queue-pause', 'review', 'review-marks', 'sidebar-search', 'swarm-account-start', 'swarm-allowance', 'swarm-hierarchy', 'swarm-native-start', 'swarm-status', 'swarm-worktrees', 'trouble', 'usage'];
const BY_DESIGN = {
  'AC-147': { stages: ['Test-all output evidence (test/scripts)', 'Leftovers'], file: 'scripts/test-all (one command, one summary, nothing left running)' },
  'AC-153': { stages: ['Links (README and ledger)'], file: 'scripts/check-links' },
  'AC-304': { stages: ['Release receipt'], file: 'scripts/test-release-reporter.js (a run with no reruns is a complete green receipt)' },
  // The daily-use matrix, now run in the standalone app only (VS Code is retired).
  'STANDALONE-AC-15': { stages: MATRIX.map(n => `UI ${n}`), file: 'the STANDALONE-AC-15 scenario matrix, in the standalone host' },
};

function map(root) {
  const all = criteria(root), srcs = sources(root);
  const byId = new Map(all.map(c => [c.id, { ...c, stages: new Set(), files: new Set(), optional: new Set() }]));
  for (const [id, extra] of Object.entries(BY_DESIGN)) { const c = byId.get(id); if (c) { extra.stages.forEach(s => c.stages.add(s)); c.files.add(extra.file); } }
  for (const s of srcs) for (const id of mentions(s.text)) {
    const c = byId.get(id); if (!c) continue;
    if (s.kind === 'gate') { c.stages.add(s.stage); c.files.add(s.file); } else c.optional.add(`${s.stage} — ${s.kind}`);
  }
  const order = id => [['AC-', 0], ['STANDALONE-AC-', 1], ['MODHOOK-AC-', 2]].find(([p]) => id.startsWith(p))[1] * 1000 + Number(id.match(/\d+$/)[0]);
  return [...byId.values()].sort((a, b) => order(a.id) - order(b.id)).map(c => {
    let status, reason = null;
    if (c.stages.size) status = 'gate';
    else {
      const hit = OWNER.find(([re]) => re.test(c.text));
      if (hit) { status = 'owner/live/device-only'; reason = `its Verify needs ${hit[1]}`; }
      else if (c.optional.size) { status = 'owner/live/device-only'; reason = 'only a scenario outside the default gate names it'; }
      else { status = 'not in the gate'; reason = 'no gate test names it'; }
    }
    return { id: c.id, title: c.title, checked: c.checked, status, reason, stages: [...c.stages].sort(), files: [...c.files].sort(), optional: [...c.optional].sort() };
  });
}

function summary(rows) {
  const count = s => rows.filter(r => r.status === s).length;
  return { total: rows.length, gate: count('gate'), ownerOnly: count('owner/live/device-only'), notInGate: count('not in the gate') };
}

function markdown(rows) {
  const s = summary(rows);
  const esc = t => String(t).replace(/\|/g, '\\|');
  const lines = [
    '# Gate coverage of the acceptance criteria',
    '',
    'Generated by `node scripts/ac-coverage.js --write` from the criteria (docs/overseer-rfc.md, docs/rfcs/standalone-vscodium.md, docs/rfcs/mods-hooks.md) and the tests `scripts/test-all` runs. Do not edit by hand. A criterion is mapped to a stage when that stage\'s tests name it; that the stage passes proves the named checks, not necessarily the whole Verify clause (the ledger, docs/verification, says which clauses are verified). `scripts/test-all` prints, at the end of every run, which of these criteria that run covered.',
    '',
    `**${s.total} criteria: ${s.gate} checked by the gate, ${s.ownerOnly} owner/live/device-only, ${s.notInGate} not in the gate yet.**`,
    '',
    '| Criterion | Title | Gate stages (or why not) |',
    '| --- | --- | --- |',
    ...rows.map(r => `| ${r.id} | ${esc(r.title)} | ${r.status === 'gate' ? esc(r.stages.join(', ')) : `**${r.status}**: ${esc(r.reason)}${r.optional.length ? ` (${esc(r.optional.join('; '))})` : ''}`} |`),
    '',
  ];
  return lines.join('\n');
}

/** For scripts/test-all: the criteria this run covered (every stage naming them ran and passed, flaky included). */
function report({ root, results, flaky = [] }) {
  const rows = map(root), ran = new Map();
  for (const r of results) ran.set(r.name, ran.has(r.name) ? ran.get(r.name) && (r.ok || r.flaky) : (r.ok || r.flaky));
  // The browser checks run as several stages; any of them stands for test/browser.
  const browser = [...ran].filter(([n]) => /^Browser /.test(n));
  if (browser.length) ran.set('Browser UI checks (test/browser)', browser.every(([, ok]) => ok));
  const covered = [], failed = [], notRun = [];
  for (const r of rows.filter(r => r.status === 'gate')) {
    const seen = r.stages.filter(s => ran.has(s));
    if (!seen.length) notRun.push(r.id);
    else if (seen.every(s => ran.get(s))) covered.push(r.id); else failed.push(r.id);
  }
  const s = summary(rows);
  const out = path.join(root, '.test-all-logs', process.env.OVERSEER_TEST_RUN || 'last', 'ac-coverage.json');
  try { fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 }); fs.writeFileSync(out, JSON.stringify({ covered, failed, notRun, rows }, null, 2)); } catch {}
  return [
    `\nAC coverage (docs/gate/ac-coverage.md): ${s.total} criteria, ${s.gate} with gate tests, ${s.ownerOnly} owner/live/device-only, ${s.notInGate} not in the gate.`,
    `  This run covered ${covered.length}${flaky.length ? ' (some through a flaky stage)' : ''}: ${covered.join(', ') || 'none'}`,
    failed.length ? `  Not covered, a stage naming them failed: ${failed.join(', ')}` : '',
    notRun.length ? `  Not covered, their stages did not run: ${notRun.length} (${notRun.slice(0, 40).join(', ')}${notRun.length > 40 ? ', …' : ''})` : '',
    `  Written to ${path.relative(root, out)}`,
  ].filter(Boolean).join('\n');
}

module.exports = { criteria, mentions, map, summary, markdown, report };

if (require.main === module) {
  const root = path.resolve(__dirname, '..'), rows = map(root), s = summary(rows);
  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.join(root, 'docs/gate'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/gate/ac-coverage.md'), markdown(rows));
    fs.writeFileSync(path.join(root, 'docs/gate/ac-coverage.json'), JSON.stringify({ summary: s, criteria: rows }, null, 2) + '\n');
  }
  console.log(`${s.total} criteria: ${s.gate} checked by the gate, ${s.ownerOnly} owner/live/device-only, ${s.notInGate} not in the gate`);
}
