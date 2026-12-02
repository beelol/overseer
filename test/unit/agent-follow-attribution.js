// File-only harnesses must not be described as reporting their current file.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), Module = require('module'), vm = require('vm');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const originalLoad = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : originalLoad.call(this, name, ...args); };
const { Review } = require('../../extension/src/review');
Module._load = originalLoad;
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-follow-attribution-'));
  const dom = new JSDOM('<div id="follow-path"></div><div id="follow-why"></div><i id="follow-icon"></i><section id="follow-view"></section><button id="follow-again"></button>');
  try {
    fs.writeFileSync(path.join(root, 'a.txt'), 'file contents\n');
    const run = { id: 'r', capabilities: { file_activity: 'unknown' } }, posted = [];
    const session = { repo: { rootUri: { fsPath: root } }, display: { entries: [] } };
    const review = Object.create(Review.prototype);
    Object.assign(review, { model: { run: () => run }, followSeq: 0, followLatest: new Map(), manager: {
      panelFor: () => ({ session }), postFollow: (_, message) => posted.push(message),
    } });
    await review.showFollow('r', { path: 'a.txt' });
    assert.strictEqual(posted.at(-1).evidenceOnly, true, 'actual host payload identifies file-only evidence');
    run.capabilities.file_activity = 'native';
    await review.showFollow('r', { path: 'a.txt' });
    assert.strictEqual(posted.at(-1).evidenceOnly, false, 'reported agent activity retains native attribution');
    review.lastFile = new Map();
    review.head = { defaultTarget: async () => ({ path: 'a.txt', attribution: 'its first changed file' }) };
    await review.followAgain('r');
    assert.strictEqual(posted.at(-1).inferred, true, 'first changed file is not an observed agent position');
    review.lastFile.set('r', { path: 'a.txt', attribution: 'edit tool' });
    await review.followAgain('r');
    assert.strictEqual(posted.at(-1).inferred, false, 'actual observed activity clears fallback attribution');


    await review.showFollow('r', { path: 'a.txt', paused: true });
    assert.strictEqual(posted.at(-1).paused,true);assert.strictEqual(session.followShown.paused,true);const pausedPayload=posted.at(-1);

    const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
    const code = source.slice(source.indexOf('async function applyFollowFile(value)'), source.indexOf("window.addEventListener('message'"));
    let savedState = {};
    const context = vm.createContext({ document: dom.window.document, followSeq: 0, followSource: 'agent', followInferred: false, followPath: 'a.txt', view: 'follow', identity: { runId: 'r' }, followEditor: { saveViewState: () => ({ scrollTop: 42 }) }, vscode: { getState: () => savedState, setState: state => { savedState = state; } },
      followAgainButton: dom.window.document.getElementById('follow-again'), followView: dom.window.document.getElementById('follow-view'),
      markFollowed() {}, showFollowProblem() {}, renderFollowToggle() {},
    });
    vm.runInContext(source.slice(source.indexOf('function persistFollowPresentation()'), source.indexOf('async function applyFollowFile(value)')), context);
    vm.runInContext(code, context);
    const apply = async message => { context.message = { ...message, problem: 'Unreadable fixture', text: undefined }; await vm.runInContext('applyFollowFile(message)', context); };
    const why = () => dom.window.document.getElementById('follow-why').textContent;
    await apply({ ...posted[0], source: 'agent' });
    assert.match(why(), /does not report its current file/, 'actual renderer displays the limit');
    assert(!/The agent is here/.test(why()), 'file-only fallback cannot claim a known agent position');
    await apply({ ...posted[1], source: 'agent' });
    assert.match(why(), /The agent is here/);
    await apply({ ...posted[2], source: 'agent' });
    assert.match(why(), /has not reported its current file yet/);
    assert(!/The agent is here/.test(why()), 'a native-capable harness still needs an actual observed position');
    vm.runInContext('persistFollowPresentation()', context);
    assert.strictEqual(savedState.followPresentation.inferred, true, 'actual presentation storage preserves inferred attribution');
    await apply({ ...posted[3], source: 'agent' });
    assert.match(why(), /The agent is here/);
    await apply({ ...posted[1], seq: 5, source: 'user', evidenceOnly: true });
    assert.match(why(), /You picked this file/, 'user selection keeps its explicit attribution');
    assert.match(why(), /does not report its current file/);
    await apply({ ...posted[1], seq: 2, source: 'agent' });
    assert.match(why(), /You picked this file/, 'stale payload cannot replace current attribution');
    const restored = { ...session };
    Object.assign(review, { scopes: new Map(), followNotes: new Map(), unavailable() {}, repoFor: async () => session.repo, currentComparison: async () => ({}),
      model: { run: () => run, workspace: () => ({ id: 'w', path: root }) } });
    review.manager.sessionFor = () => restored; review.manager.attach = async () => {};
    await review.open('r', { panel: {}, presentation: savedState.followPresentation });
    assert.strictEqual(restored.followShown.inferred, true, 'remount restores persisted inference');
    await review.open('r', { panel: {}, presentation: { runId: 'r', path: 'a.txt', source: 'agent' } });
    assert.strictEqual(restored.followShown.inferred, true, 'legacy unqualified presentation cannot claim observation');
    review.lastFile.clear(); review.head.defaultTarget = async () => undefined;
    await review.followAgain('r');
    const empty = posted.at(-1);
    assert.strictEqual(empty.inferred, true, 'no target is explicitly unobserved');
    assert.equal(empty.path, '');
    await apply(empty);
    assert(!/The agent is here/.test(why()), 'empty state cannot claim an observed position');
    await apply({...pausedPayload,seq:empty.seq+1});assert.match(why(),/paused/);assert(!dom.window.document.getElementById('follow-again').hidden,'restored pause exposes Resume even for agent-source files');
    // AC-29: Follow switched off in the code view says it stays, keeps the marks, and the toggle is the way back.
    await review.showFollow('r', { path: 'a.txt', line: 1 });
    await review.followOff('r');
    const off = posted.at(-1);
    assert.strictEqual(off.paused, true); assert.strictEqual(off.off, true); assert.strictEqual(session.followShown.off, true, 'Follow off is kept with the file shown');
    await apply({ ...off, seq: off.seq + 100 });
    assert.match(why(), /Follow is off/); assert(dom.window.document.getElementById('follow-again').hidden, 'off: the toggle, not a second button, turns Follow back on');
        console.log('Follow attribution, native/user/stale, persistence/remount/legacy and empty boundaries PASS');
  } finally { dom.window.close(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
