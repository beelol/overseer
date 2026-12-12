// VS Code reports panel disposal asynchronously; opening another agent's work must not be undone.
const assert = require('assert');
const Module = require('module');
const { EventEmitter } = require('events');
const vscode = { ViewColumn: { One: 1, Two: 2 }, window: { tabGroups: { all: [{ tabs: [], viewColumn: 1 }] } }, commands: { executeCommand: async () => {} } };
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { Arrangement } = require('../../extension/src/arrangement');
Module._load = load;
(async () => {
  const panels = new Map(); let arrangement, targetDisposed = false, priorGroupRetained = false;
  for(const defaultWorkspace of [false,true]) {
    panels.clear();targetDisposed=false;priorGroupRetained=false;
  const oldSession = { overseer: { runId: 'old' } };
  panels.set(oldSession, { dispose() { panels.delete(oldSession); setImmediate(() => arrangement.onReviewClosed('old')); } });
  const review = { manager: { panels, shells: new Map(), closeShells() {} }, open: async id => {
    priorGroupRetained = panels.has(oldSession);
    const session = { overseer: { runId: id } };
    panels.set(session, { dispose() { targetDisposed = true; panels.delete(session); } });
  } };
  review.present = async id => { await review.open(id); return { loaded: Promise.resolve() }; };
  arrangement = new Arrangement({ context: { workspaceState: { get: (_, fallback) => fallback, update: async () => {} } }, center: { open: async () => {} }, review, model: { run: id => ({ id }), rootRun: run => run }, client: new EventEmitter(), log() {} });
  arrangement.defaultWorkspace = defaultWorkspace;
  // Native column acknowledgement has separate workspace tests. This contract
  // isolates review ownership/disposal for both persistent and legacy layouts.
  if(defaultWorkspace)arrangement.workspaceLayout=async()=>({inspection:1,conversation:2});
  arrangement.runId = 'old'; arrangement.current = 'split';
  await arrangement.openReview('requested');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(priorGroupRetained, true, 'open replacement before disposing the last old tab so VS Code retains the editor group and its width');
  assert.strictEqual(targetDisposed, false, 'the old panel close notification must not close the requested new work page');
  assert.strictEqual(arrangement.runId, 'requested', 'arrangement ownership follows the work page that was opened');
  assert.strictEqual(arrangement.current, 'split');
  }
  arrangement.current = 'chat';
  arrangement.preference = 'auto';
  arrangement.model.run = id => ({ id, workspace_id: 'same-workspace' });
  let finishLookup, finishSplit;
  arrangement.changes = () => new Promise(resolve => { finishLookup = resolve; });
  let splits = 0;
  arrangement.split = (id, options) => {
    assert.equal(id, 'requested');
    assert.deepEqual(options, { follow: true });
    splits++;
    return new Promise(resolve => { finishSplit = resolve; });
  };
  await arrangement.onEvent({ run_id: 'requested', kind: 'tool', payload: { id: 'edit' } });
  const announced = arrangement.onEvent({ run_id: 'requested', kind: 'file_activity' });
  const result = run_id => ({ run_id, kind: 'tool_result', payload: { id: 'edit', status: 'completed' } });
  await arrangement.onEvent(result('other-run'));
  assert.equal(splits, 0, 'same tool ID from a different actor must not trigger first edit');
  const completing = arrangement.onEvent(result('requested'));
  assert.equal(splits, 1, 'the actual completion starts the split before the change lookup returns');
  await arrangement.onEvent({ run_id: 'requested', kind: 'turn_done' });
  finishLookup(1);
  await announced;
  assert.equal(splits, 1, 'a later comparison result must not start a second split');
  finishSplit();
  await completing;
  console.log('Review navigation retains the requested agent despite late prior-panel disposal');
})().catch(error => { console.error(error); process.exitCode = 1; });
