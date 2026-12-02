// cdp.command runs a palette title through the fixture's extension host (no palette, keyboard or OS
// focus), resolves titles to ids exactly, fails loudly on unknown ones, and refuses the real palette
// beside other scenarios. Fake host and workbench; no UI or process launch.
'use strict';
const assert = require('assert/strict');
const { Cdp, WORKBENCH_COMMANDS } = require('../ui/cdp');

function fixture({ results = {}, quick = () => false, origin = () => 1, registered = ['workbench.action.reloadWindow', 'workbench.action.closeSidebar'], beginErrors = [] } = {}) {
  const begun = [], polled = [];
  let resets = 0, tables = 0;
  const host = {
    async commands() {
      tables++;
      return {
        contributed: [
          { id: 'overseer.openCenter', title: 'Open Overseer View', category: 'Overseer', hidden: false },
          { id: 'overseer.switchAgent', title: 'Switch Agent…', category: 'Overseer', hidden: false },
          { id: 'overseer.hiddenOne', title: 'Hidden', category: 'Overseer', hidden: true },
          { id: 'a.one', title: 'Twin', category: 'Same', hidden: false },
          { id: 'b.two', title: 'Twin', category: 'Same', hidden: false },
        ],
        registered,
      };
    },
    async begin(id, args) {
      if (beginErrors.length) throw Object.assign(new Error('socket'), { code: beginErrors.shift() });
      begun.push({ id, args }); return String(begun.length);
    },
    async call(method, { ticket }) {
      assert.equal(method, 'result'); polled.push(ticket);
      const next = results[ticket];
      return typeof next === 'function' ? next() : next || { state: 'done' };
    },
    reset() { resets++; },
  };
  const cdp = Object.create(Cdp.prototype);
  cdp.host = host;
  let focused = 0;
  cdp.focusWorkbench = async () => { focused++; };
  cdp.evalWorkbench = async expression => expression === 'performance.timeOrigin' ? origin() : { quick: quick(), dialog: false, toasts: 0 };
  cdp.paletteCommand = async title => { throw new Error('palette used for ' + title); };
  return { cdp, begun, polled, get resets() { return resets; }, get tables() { return tables; }, get focused() { return focused; } };
}

(async () => {
  delete process.env.OVERSEER_TEST_UI_PARALLEL;
  {
    const f = fixture();
    assert.equal(await f.cdp.command('Overseer: Open Overseer View'), 'Overseer: Open Overseer View');
    assert.deepEqual(f.begun, [{ id: 'overseer.openCenter', args: [] }], 'the contributed title runs its exact id once');
    assert.equal(f.focused, 1, 'keyboard focus moves to the workbench first, as the palette does');
    await f.cdp.command('Overseer: Switch Agent');
    await f.cdp.command('Overseer: Switch Agent...');
    assert.deepEqual(f.begun.slice(1).map(b => b.id), ['overseer.switchAgent', 'overseer.switchAgent'], 'a trailing ellipsis is optional, as in the palette');
    await f.cdp.command('View: Close Primary Side Bar');
    assert.equal(f.begun.at(-1).id, 'workbench.action.closeSidebar', 'workbench titles come from the explicit table');
    assert.equal(f.tables, 1, 'the command table is read once per window');
    const before = f.begun.length;
    await assert.rejects(f.cdp.command('Overseer: No Such Command'), /Unknown command title/);
    await assert.rejects(f.cdp.command('Overseer: Hidden'), /Unknown command title/, 'a command hidden from the palette is not a palette title');
    await assert.rejects(f.cdp.command('Same: Twin'), /Ambiguous command title/);
    await assert.rejects(f.cdp.command('View: Toggle Terminal'), /not registered/, 'a table id the editor lacks fails');
    assert.equal(f.begun.length, before, 'nothing runs for an unresolved title');
  }
  {
    const f = fixture({ results: { 1: { state: 'failed', error: 'boom' } } });
    await assert.rejects(f.cdp.command('Overseer: Open Overseer View'), /Open Overseer View \(overseer.openCenter\) failed: boom/);
  }
  {
    // A command that asks a question returns once it is asked; its later failure is reported.
    let asked = false, state = { state: 'pending' };
    const f = fixture({ quick: () => asked, results: { 1: () => { asked = true; return state; } } });
    await f.cdp.command('Overseer: Switch Agent…');
    state = { state: 'failed', error: 'picked nothing' };
    asked = false;
    await assert.rejects(f.cdp.command('Overseer: Open Overseer View'), /Command Overseer: Switch Agent… failed: picked nothing/);
    assert.equal(f.begun.length, 1, 'the next command does not run after an earlier failure');
  }
  {
    const f = fixture({ results: { 1: () => { throw new Error('must not poll a reload'); } } });
    assert.equal(await f.cdp.command('Developer: Reload Window'), 'Developer: Reload Window');
    assert.deepEqual(f.polled, [], 'a reload is not polled: its host goes away');
  }
  {
    // A command that replaces its own window (Close the Overseer Layout) takes its host with it.
    let reopened = false;
    const gone = () => { reopened = true; throw new Error('Host probe closed without a response'); };
    const f = fixture({ results: { 1: gone }, origin: () => reopened ? 2 : 1 });
    assert.equal(await f.cdp.command('Overseer: Open Overseer View'), 'Overseer: Open Overseer View', 'a replaced document accepts the lost host');
    const g = fixture({ results: { 1: () => { throw new Error('Host probe closed without a response'); } } });
    g.cdp.documentReplaced = async () => false;
    await assert.rejects(g.cdp.command('Overseer: Open Overseer View'), /closed without a response/, 'a host lost while the window stays is a failure');
  }
  {
    const f = fixture({ beginErrors: ['ENOENT'] });
    await f.cdp.command('Overseer: Open Overseer View');
    assert.equal(f.resets, 1, 'an absent socket (host restarting) waits for the channel once');
    assert.equal(f.begun.length, 1, 'the command is sent once');
    const g = fixture({ beginErrors: ['ENOENT', 'ENOENT'] });
    await assert.rejects(g.cdp.command('Overseer: Open Overseer View'), /socket/);
  }
  {
    process.env.OVERSEER_TEST_UI_PARALLEL = '1';
    const f = fixture();
    await assert.rejects(f.cdp.command('Overseer: Open Overseer View', { palette: true }), /not safe beside other scenarios.*EXCLUSIVE/);
    f.cdp.host = undefined;
    await assert.rejects(f.cdp.command('Overseer: Open Overseer View'), /no host probe/);
    delete process.env.OVERSEER_TEST_UI_PARALLEL;
    await assert.rejects(f.cdp.command('Overseer: Open Overseer View'), /palette used/, 'alone, a window without a probe uses the palette');
  }
  for (const [title, id] of Object.entries(WORKBENCH_COMMANDS)) {
    assert.match(id, /^(overseer|workbench|notifications)\./, `${title} maps to a command the host probe may run`);
    assert.equal(title, title.replace(/(?:…|[.]{3})$/, ''), 'table titles are stored without a trailing ellipsis');
  }
  console.log('cdp.command: host execution by exact title, loud unknown/ambiguous titles, no palette beside other scenarios PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
