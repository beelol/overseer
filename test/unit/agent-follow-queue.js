// Follow keeps up with fast edits. An edit a concurrent read already saw never lands on the end
// of the file; edits faster than the dwell are shown in order, those to one file combined.
const assert = require('assert/strict'), Module = require('module');
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review'); Module._load = load;
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  // 1. The cause of the jump: the second of two reads of one file finds nothing new.
  {
    const r = Object.create(Review.prototype), got = [];
    const lines = Array.from({ length: 300 }, (_, i) => `L${i + 1}: original`);
    const base = lines.join('\n') + '\n';
    lines[39] += ' (edited)'; lines[41] += ' (edited)';
    const now = lines.join('\n') + '\n', run = { id: 'a', workspace_id: 'w' };
    Object.assign(r, { embedded: false, observed: new Map([['/fixture/a.txt', base]]), observing: new Map(), lastReveal: new Map(), follow: new Map(), followNotes: new Map(),
      model: { run: () => run, rootRun: () => run, workspace: () => ({ path: '/fixture' }) }, manager: { panelFor: () => undefined, reveal() {} },
      readText: async () => now, followAgent: (id, value) => got.push(value) });
    assert.equal(r.changedLine('x\ny\n', 'x\ny\n'), 1, 'identical texts are no change, never the last line');
    await r.onEvent({ kind: 'file_activity', run_id: 'a', payload: { paths: ['a.txt'] } });
    // The same text again: a later event whose edit the first read already contained.
    const second = r.onEvent({ kind: 'file_activity', run_id: 'a', payload: { paths: ['a.txt'] } });
    await second;
    assert.deepEqual(got.map(v => [v.line, v.end, !!v.repeat]), [[40, 42, false], [40, 42, true]], 'the repeat keeps the lines the first read found');
    assert(got.every(v => v.line < 300), 'never the bottom of the file');
    const fresh = r.changedRange(undefined, 'new\nfile\n');
    assert.deepEqual(fresh, { start: 1, end: 2 }, 'a new file is its top');
    const rewrite = r.changedRange(base, base.replace('L150: original', 'L150: rewritten'));
    assert.deepEqual(rewrite, { start: 150, end: 150 }, 'a whole-file Write shows where it actually changed');
  }
  // Two reads of one file overlap: the slower one starts from the text before both edits. Follow has gone on to another file and stays there.
  {
    const r = Object.create(Review.prototype), got = [];
    const lines = Array.from({ length: 300 }, (_, i) => `L${i + 1}: original`), base = lines.join('\n') + '\n';
    lines[59] += ' (edited)'; const first = lines.join('\n') + '\n';
    lines[249] += ' (edited)'; const both = lines.join('\n') + '\n', run = { id: 'a', workspace_id: 'w' };
    let release; const slow = new Promise(done => release = done), reads = [slow, first, both];
    Object.assign(r, { embedded: false, observed: new Map([['/fixture/a.txt', base]]), observing: new Map(), lastReveal: new Map(), lastFile: new Map(), follow: new Map(), followNotes: new Map(),
      model: { run: () => run, rootRun: () => run, workspace: () => ({ path: '/fixture' }) }, manager: { panelFor: () => undefined, reveal() {} },
      readText: async () => reads.shift(), followAgent: (id, value) => { got.push(value); r.lastFile.set(id, value); } });
    const edit = () => r.onEvent({ kind: 'file_activity', run_id: 'a', payload: { paths: ['a.txt'] } });
    const late = edit(); await wait(5);
    await edit(); await edit();
    r.lastFile.set('a', { path: 'b.txt' });
    release(both); await late;
    assert.deepEqual(got.map(v => [v.line, v.end]), [[60, 60], [250, 250]], 'the late read adds no stop at lines 60–250');
  }
  // A finished-edit report for a file already waiting adds no stop behind the final edit.
  {
    const r = Object.create(Review.prototype), shown = [];
    Object.assign(r, { followDwellMs: 20, lastFile: new Map(), log() {}, head: { modeFor: () => 'follow' },
      manager: { panelFor: () => ({ session: {} }), postOverseer() {} }, showFollow: async (id, value) => shown.push(value) });
    for (const [p, line, repeat] of [['c.txt', 1], ['a.txt', 250], ['b.txt', 210], ['a.txt', 250, true]]) r.followAgent('r', { path: p, line, end: line, repeat });
    await wait(200);
    assert.deepEqual(shown.map(v => v.path), ['c.txt', 'a.txt', 'b.txt'], 'Follow ends on the final edit');
  }
  // 2. A burst: every file visited in order, each at least the dwell, same-file edits combined, the last edit last.
  {
    const r = Object.create(Review.prototype), shown = [], trail = [];
    Object.assign(r, { followDwellMs: 60, lastFile: new Map(), log() {}, head: { modeFor: () => 'follow' },
      manager: { panelFor: () => ({ session: {} }), postOverseer() {}, postFollowTrail: (_, v) => trail.push(v.queued) },
      showFollow: async (id, value) => shown.push({ ...value, t: Date.now() }) });
    const burst = [['a.txt', 40, 40], ['b.txt', 100, 100], ['b.txt', 104, 105], ['b.txt', 1, 1, true], ['new.txt', 1, 2], ['a.txt', 200, 200]];
    for (const [p, line, end, repeat] of burst) r.followAgent('r', { path: p, line, end, repeat });
    await wait(400);
    assert.deepEqual(shown.map(v => v.path), ['a.txt', 'b.txt', 'new.txt', 'a.txt'], 'every file in order, nothing skipped');
    const b = shown[1];
    assert.deepEqual([b.line, b.end, b.combined], [100, 105, 1], 'edits waiting for one file are one view of their lines; a confirmation adds nothing');
    for (let i = 1; i < shown.length; i++) assert(shown[i].t - shown[i - 1].t >= 55, 'each edit stays on screen for the dwell');
    assert.equal(shown.at(-1).line, 200, 'ends on the final edit');
    assert(trail.some(n => n >= 2), 'the trail counts edits still waiting');
  }
  // 3. The owner picks a file: edits that were waiting do not pull them away.
  {
    const r = Object.create(Review.prototype), shown = [];
    Object.assign(r, { followDwellMs: 60, lastFile: new Map(), log() {}, head: { modeFor: () => 'follow' },
      manager: { panelFor: () => ({ session: {} }), postOverseer() {} }, showFollow: async (id, value) => shown.push(value) });
    r.followAgent('r', { path: 'a.txt', line: 1 }); r.followAgent('r', { path: 'b.txt', line: 2 });
    r.followReset('r'); await wait(150);
    assert.deepEqual(shown.map(v => v.path), ['a.txt'], 'a choice of the owner clears what was waiting');
  }
  console.log('Follow keeps up with fast edits: no jump to the end, every edit in order with a dwell, same-file edits combined PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
