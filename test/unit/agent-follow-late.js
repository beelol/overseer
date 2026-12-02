// Follow on a loaded Mac (agent-head and review-files under parallel load). Two late arrivals no
// longer move Follow backwards:
//   1. A harness's report of an edit that Follow already showed from the disk, after Follow moved on
//      to another file: it is the same write (same modification time), so it is not queued again.
//      A new edit of that file (a new modification time) is still followed.
//   2. "Follow the agent" looking up the agent's first change: a file the owner picks while it looks
//      stays on screen.
// No app, daemon or model is launched. Run: node test/unit/agent-follow-late.js
const assert = require('assert/strict'), Module = require('module'), fs = require('fs'), os = require('os'), path = require('path');
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review'); Module._load = load;
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-follow-late-'));
  try {
    for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(root, f), `${f}\n`);
    // 1. Disk shows a.txt then b.txt; the harness's report of the a.txt write arrives afterwards.
    {
      const r = Object.create(Review.prototype), shown = [];
      Object.assign(r, { followDwellMs: 20, lastFile: new Map(), log() {}, head: { modeFor: () => 'follow' },
        manager: { panelFor: () => ({ session: { repo: { rootUri: { fsPath: root } } } }), postOverseer() {}, postFollowTrail() {} },
        showFollow: async (id, value) => shown.push(value.path) });
      const mtime = f => fs.statSync(path.join(root, f)).mtimeMs;
      r.diskShown = new Map([['r', new Map([['a.txt', mtime('a.txt')], ['b.txt', mtime('b.txt')]])]]);
      r.followAgent('r', { path: 'a.txt', line: 1, disk: true });
      r.followAgent('r', { path: 'b.txt', line: 1, disk: true });
      await wait(80);
      r.followAgent('r', { path: 'a.txt', line: 1, attribution: 'reported late' });
      await wait(80);
      assert.deepEqual(shown, ['a.txt', 'b.txt'], 'the late report of a write already shown does not take Follow back');
      assert.equal(r.lastFile.get('r').path, 'b.txt');
      // A new edit of a.txt (its modification time moves) is followed.
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(path.join(root, 'a.txt'), later, later);
      r.followAgent('r', { path: 'a.txt', line: 1 });
      await wait(80);
      assert.deepEqual(shown, ['a.txt', 'b.txt', 'a.txt'], 'a new edit of the file is followed');
    }
    // 2. The owner picks a file while "Follow the agent" looks up the agent's first change.
    {
      const r = Object.create(Review.prototype), shown = [];
      let release; const lookup = new Promise(res => { release = res; });
      Object.assign(r, { lastFile: new Map(), followLatest: new Map(), followSeq: 0, log() {}, model: { run: () => ({}) },
        head: { modeFor: () => 'follow', defaultTarget: () => lookup },
        manager: { panelFor: () => ({ session: {} }), postFollow() {} },
        showFollow: async (id, value) => { r.followLatest.set(id, ++r.followSeq); shown.push(`${value.source}:${value.path}`); } });
      const again = r.followAgain('r');
      await r.showFollow('r', { path: 'src/deep/nested.txt', source: 'user' });
      release({ path: 'a.txt', line: 2 });
      await again;
      assert.deepEqual(shown, ['user:src/deep/nested.txt'], 'the file the owner picked stays; the late lookup does not replace it');
      // Without a pick meanwhile, the lookup is shown.
      const again2 = r.followAgain('r');
      await again2;
      assert.equal(shown.at(-1), 'agent:a.txt');
    }
    console.log('Follow ignores late reports of writes it showed from disk, and keeps a pick made during its lookup PASS');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
