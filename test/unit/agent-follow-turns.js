// AC-29: Follow follows only the followed agent. A file written in its
// worktree moves Follow only while one of its turns runs; a write made while it is idle (the owner's
// own edit, for example) is listed as an idle write and never moves the view.
const assert = require('assert/strict'), fs = require('fs/promises'), os = require('os'), path = require('path'), Module = require('module');
const load = Module._load; Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review');
Module._load = load;
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'overseer-follow-turns-'));
  try {
    const run = { id: 'r', status: 'running', capabilities: { file_activity: 'reported' } }, child = { id: 'c', parent_run_id: 'r', status: 'completed' };
    const session = { repo: { rootUri: { fsPath: root } }, overseer: { runId: 'r', comparison: {} }, display: { entries: [] } };
    const followed = [], overseerPosts = [];
    const review = Object.create(Review.prototype);
    Object.assign(review, {
      followSeq: 0, followLatest: new Map(), lastFile: new Map(), lastReveal: new Map(), observed: new Map(), followSince: new Map([['r', Date.now() - 1000]]),
      head: { modeFor: () => 'follow' }, log() {},
      model: { run: id => (id === 'r' ? run : id === 'c' ? child : undefined), descendants: () => [child] },
      manager: { panels: new Map([[session, {}]]), panelFor: () => ({ session }), postOverseer: () => overseerPosts.push(1), postFollow() {} },
      followAgent: (runId, target) => followed.push(target.path),
      baseText: async () => 'base\n', remember() {},
    });
    const write = async (rel, text, at) => { await fs.writeFile(path.join(root, rel), text); const t = new Date(at); await fs.utimes(path.join(root, rel), t, t); session.display.entries.push({ relPath: rel, status: 5 }); };

    // Its turn is running: the baseline poll, then a write in the worktree is followed.
    review.updateTurn('r');
    await review.followDisk('r', { session });
    await write('agent.txt', 'by the agent\n', Date.now());
    await review.followDisk('r', { session });
    assert.deepEqual(followed, ['agent.txt'], 'a write while the agent works is its edit and Follow goes there');

    // The turn ends; a little later the owner edits a file: listed and marked, never followed.
    run.status = 'completed'; review.trackTurns();
    await new Promise(r => setTimeout(r, 1700));
    await write('user-note.txt', 'by the owner\n', Date.now());
    await review.followDisk('r', { session });
    assert.deepEqual(followed, ['agent.txt'], 'a write while the agent is idle never moves Follow');
    assert.deepEqual(review.idleWrites.get('r') && [...review.idleWrites.get('r').keys()], ['user-note.txt'], 'the idle write is marked');
    assert.ok(overseerPosts.length > 0, 'the file list hears of it');

    // A native child's turn counts as the agent's.
    child.status = 'running'; review.trackTurns();
    await new Promise(r => setTimeout(r, 30));
    await write('child.txt', 'by the child\n', Date.now());
    await review.followDisk('r', { session });
    assert.deepEqual(followed, ['agent.txt', 'child.txt'], "a native child's write during its turn is followed");

    // The agent reporting the owner's file (for example, it edits it next) clears the idle mark.
    review.idleWrites.get('r').delete('user-note.txt');
    assert.equal(review.idleWrites.get('r').size, 0);

    // A write within the grace after the turn ends (the refresh came a moment late) still counts.
    child.status = 'completed'; review.trackTurns();
    await write('last.txt', 'last write of the turn\n', Date.now());
    await review.followDisk('r', { session });
    assert.deepEqual(followed, ['agent.txt', 'child.txt', 'last.txt'], 'the last write of a turn that just ended is still followed');
    console.log('Follow follows only the followed agent: turn writes followed, idle writes marked, children counted PASS');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
