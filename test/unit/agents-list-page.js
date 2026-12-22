// The Hierarchy's page (extension/media/agents-list-view.js) keeps the keyboard where it was, as the
// native tree did: on its row when the row folds (ArrowLeft) and when the extension sends new rows,
// on the row now in its place when that one went away (archived with ⌘⌫); a redraw never moves the
// keyboard itself, so new rows never take it from the editor. It tells the extension when
// it has the keyboard (the list's keybindings read that), and a line quoting an agent is its content.
// Run: node test/unit/agents-list-page.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
let checks = 0;
const check = (ok, what) => { assert.ok(ok, what); checks++; };

const page = () => {
  const dom = new JSDOM('<!doctype html><body data-view="hierarchy"><main id="agents"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, posted = [];
  w.acquireVsCodeApi = () => ({ postMessage: m => posted.push(m) });
  w.Element.prototype.scrollIntoView = () => {}; // jsdom lays nothing out
  for (const name of ['ui.js', 'agents-list.js', 'agents-list-view.js']) w.eval(media(name));
  const send = m => w.dispatchEvent(new w.MessageEvent('message', { data: m }));
  const row = id => w.document.querySelector(`.alist-row[data-row="${id}"]`);
  // The row the keys act on: the focused row, or the row kept as its place while the page's body has the keyboard.
  const focused = () => { const a = w.document.activeElement; if (a?.dataset?.row) return a.dataset.row; return a === w.document.body ? w.document.querySelector('.alist-row[tabindex="0"]')?.dataset.row : undefined; };
  const key = (id, k) => row(id).dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true }));
  return { w, posted, send, row, focused, key, close: () => w.close() };
};
const agent = (id, label, extra = {}) => ({ id, kind: 'agent', label, status: 'done', statusText: 'Done', open: true, ...extra });
const rows = (folded = false) => [{ id: 'repo:x', kind: 'repo', label: 'repo-x', expandable: true, expanded: true, tally: {}, children: [
  agent('agent:a', 'Alpha', { expandable: true, expanded: !folded, children: [{ id: 'child:a1', kind: 'child', label: 'Find the tokens', status: 'done', open: true }] }),
  agent('agent:b', 'Beta', { summary: 'codex app reply: all tests pass', quoted: true }),
  agent('agent:c', 'Gamma', { summary: 'Merged into main (1a2b3c4)' })] }];
const without = (list, id) => list.map(r => ({ ...r, children: r.children && without(r.children, id) })).filter(r => r.id !== id);

// Folding with ArrowLeft: the row stays the one with the keyboard, before and after the extension's rows.
{
  const p = page();
  p.send({ type: 'rows', rows: rows() });
  p.row('agent:a').focus();
  p.key('agent:a', 'ArrowLeft');
  check(p.row('agent:a').getAttribute('aria-expanded') === 'false', 'ArrowLeft folds the row');
  check(p.focused() === 'agent:a', 'and the keyboard stays on it');
  check(p.posted.some(m => m.type === 'toggle' && m.id === 'agent:a' && m.collapsed), 'the extension is told, to remember it');
  const selects = () => p.posted.filter(m => m.type === 'select').length;
  const before = selects();
  p.send({ type: 'rows', rows: rows(true) });
  check(p.focused() === 'agent:a', 'the extension\'s rows after the fold keep the keyboard on it');
  p.key('agent:a', 'ArrowRight');
  check(p.focused() === 'agent:a' && p.row('agent:a').getAttribute('aria-expanded') === 'true', 'ArrowRight unfolds it, the keyboard still on it');
  check(selects() === before, 'a redraw putting the keyboard back is not a selection');
  p.key('agent:a', 'ArrowDown');
  check(p.focused() === 'child:a1', 'and ArrowDown goes on to its child');
  check(p.posted.filter(m => m.type === 'select').at(-1)?.id === 'child:a1', 'moving to a row selects it');
  check(p.row('child:a1').classList.contains('selected') && p.row('child:a1').getAttribute('aria-selected') === 'true' &&
    !p.row('agent:a').classList.contains('selected') && p.row('agent:a').getAttribute('aria-selected') === 'false', 'and shows it at once, before the extension\'s next rows');
  p.close();
}

// The row with the keyboard went away (archived): the keyboard goes to the row now in its place, not selected.
{
  const p = page();
  p.send({ type: 'rows', rows: rows() });
  p.row('agent:b').focus();
  const selects = p.posted.filter(m => m.type === 'select').length;
  p.send({ type: 'rows', rows: without(rows(), 'agent:b') });
  check(!p.row('agent:b') && p.focused() === 'agent:c', 'the row now in its place has the keyboard');
  check(p.posted.filter(m => m.type === 'select').length === selects, 'without being selected, so ⌘⌫ again archives nothing until the owner moves');
  p.w.document.activeElement?.blur?.();
  p.send({ type: 'focus-row' });
  check(p.w.document.activeElement === p.row('agent:c'), 'Focus the Hierarchy puts the keyboard on that row, from inside the page');
  p.close();
}

// The page without the keyboard (the owner typing in the editor): new rows never take it.
{
  const p = page();
  p.send({ type: 'rows', rows: rows() });
  p.row('agent:b').focus();
  p.w.document.hasFocus = () => false;
  let refocused = 0;
  p.w.HTMLElement.prototype.focus = function () { refocused++; };
  p.send({ type: 'rows', rows: rows() });
  check(refocused === 0, 'rows that arrive while the page does not have the keyboard focus nothing');
  check(p.row('agent:b').tabIndex === 0, 'its row is still the one the keyboard comes back to');
  p.close();
}

// The page says when it has the keyboard; a line quoting the agent is its content, Overseer's line is not.
{
  const p = page();
  p.send({ type: 'rows', rows: rows() });
  p.w.dispatchEvent(new p.w.Event('focus'));
  p.w.dispatchEvent(new p.w.Event('blur'));
  check(JSON.stringify(p.posted.filter(m => m.type === 'focus').slice(-2)) === JSON.stringify([{ type: 'focus', focused: true }, { type: 'focus', focused: false }]), 'focus and blur are told to the extension');
  check(p.row('agent:b').querySelector('.alist-summary').dataset.content === 'quoted', 'the agent\'s own words are marked as its content');
  check(p.row('agent:c').querySelector('.alist-summary').dataset.content === undefined, 'Overseer\'s words are not');
  p.close();
}

// Pointer focus must not change the selection and shift the target before release.
{
  const p = page();
  p.send({ type: 'rows', rows: rows() });
  const a = p.row('agent:a'), b = p.row('agent:b');
  a.focus();
  b.dispatchEvent(new p.w.MouseEvent('mousedown', { bubbles: true }));
  b.focus();
  check(a.classList.contains('selected'), 'the previous summary stays in place during mouse-down');
  b.click();
  check(b.classList.contains('selected'), 'the click selects the target');
  check(p.posted.filter(m => m.type === 'open' && m.id === 'agent:b').length === 1, 'one click opens once');
  p.close();
}

// A refresh can move Archive to the next agent without adding, removing
// or reordering any IDs. Simulate hit testing only (jsdom has no layout).
{
  const p = page(), doc = p.w.document;
  const draw = conflicts => p.send({ type: 'rows', rows: ['a', 'b', 'c', 'd'].map((id, index) =>
    agent(id, id, { marks: conflicts && index < 2 ? ['1 conflict'] : [],
      actions: [{ id: 'archive', label: 'Archive', icon: 'archive' }] })) });
  doc.elementFromPoint = (_x, y) => {
    for (const row of doc.querySelectorAll('.alist-row')) {
      if (y >= 5 && y < 25) return row.querySelector('.alist-action');
      const height = row.querySelector('.alist-sub.with-marks') ? 44 : 29;
      if (y < height) return row;
      y -= height;
    }
    return null;
  };
  const move = x => doc.elementFromPoint(x, 102).dispatchEvent(
    new p.w.MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 102 }));
  const actions = () => p.posted.filter(m => m.type === 'run').map(m => m.id).join(',');
  draw(true);
  move(100);
  draw(true);
  doc.elementFromPoint(100, 102).click();
  check(actions() === 'c', 'a stationary pointer on an unchanged row still works');
  draw(false);
  move(101);
  const next = doc.elementFromPoint(101, 102);
  check(next === p.row('d').querySelector('.alist-action'), 'Archive now belongs to a different agent');
  next.click();
  check(actions() === 'c', 'removing badges alone cannot archive a second agent');
  move(104);
  next.click();
  check(actions() === 'c', 'the four-pixel guard still applies');
  move(105);
  next.click();
  check(actions() === 'c,d', 'intentional movement re-enables Archive');
  p.close();
}

// A native editor drop and a normal URI drop identify the same agent.
{
  const p = page(), uri = 'overseer-chat:/sample/Example.overseer-chat';
  p.send({ type: 'rows', rows: [agent('sample', 'Example', { uri, dragKey: 'sample-key' })] });
  const drag = new p.w.Event('dragstart', { bubbles: true }), data = new Map();
  drag.dataTransfer = { setData: (key, value) => data.set(key, value) };
  p.row('sample').dispatchEvent(drag);
  check(data.get('application/x-overseer-agent') === 'sample-key', 'the Agent view receives the host row key');
  check(data.get('ResourceURLs') === JSON.stringify([uri]), 'the workbench receives one virtual chat resource');
  check(data.get('text/uri-list') === uri, 'the URI list names the same resource');
  p.close();
}

console.log(`agents list page: ${checks} checks passed`);
