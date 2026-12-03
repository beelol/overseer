// G3 (standalone audit): typing "/" in an agent's reply box lists the commands and skills its
// harness reports, with what each does; arrows move, Enter or Tab picks, Esc closes, typing filters,
// and the pick is inserted as "/name " for the harness to read as written. Commands bound to Claude
// Code's own terminal are not offered; Codex and OpenCode say why nothing is listed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const eq = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message); // values from the page's realm
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main><textarea id="prompt"></textarea></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'slash-menu.js']) window.eval(media(name));
  const S = window.OverseerSlash;
  const reported = { harness: 'claude', slash_commands: ['compact', 'context', 'review', 'deploy', 'statusline', 'mcp__github__pr', 'frontend:design'], skills: ['deploy', 'frontend:design'], terminal: ['statusline'] };
  const described = [
    { name: 'compact', description: 'Free up context by summarizing the conversation so far', hint: '<optional custom summarization instructions>', builtin: true },
    { name: 'context', description: 'Show current context usage', builtin: true },
    { name: 'review', description: 'Review a pull request', builtin: true },
    { name: 'deploy', description: 'Ship the current branch' },
    { name: 'statusline', description: 'Set up the status line' },
    { name: 'frontend:design', description: 'Distinctive interface design' }];

  // What is offered: the session's own list, described; terminal-only commands left out.
  const c = S.catalog('claude', reported, described);
  eq(c.items.map(i => i.name), ['compact', 'context', 'review', 'deploy', 'mcp__github__pr', 'frontend:design']);
  eq(c.items.map(i => i.kind), ['builtin', 'builtin', 'builtin', 'skill', 'mcp', 'skill']);
  assert.equal(c.items[0].hint, '<optional custom summarization instructions>');
  assert.equal(c.items.find(i => i.name === 'mcp__github__pr').description, '', 'a command the description list does not know is still offered');
  assert.equal(S.catalog('claude', undefined, undefined).loading, true);
  eq(S.catalog('claude', undefined, [{ name: 'deploy', skill: true }]).items.map(i => i.kind), ['skill'], 'the host marks skills where no session list is at hand');
  eq(S.catalog('claude', undefined, described).items.map(i => i.name).includes('statusline'), true, 'before the first turn the described list stands in');
  for (const h of ['codex', 'codex-app', 'opencode']) { const n = S.catalog(h, reported, described); assert.equal(n.items.length, 0, h); assert.match(n.note, /as written/, h); }

  // Where a command can be typed: only at the start of the message.
  eq(S.slashQuery('/rev', 4), { query: 'rev', start: 0, end: 4 });
  eq(S.slashQuery('/', 1), { query: '', start: 0, end: 1 });
  assert.equal(S.slashQuery('see /rev', 8), null);
  assert.equal(S.slashQuery('/review now', 11), null, 'after the name the rest is its arguments');
  // Filtering: names starting with the text first, then parts of names, then descriptions.
  eq(S.filter(c.items, 'co').map(i => i.name), ['compact', 'context']);
  eq(S.filter(c.items, 'des').map(i => i.name), ['frontend:design']);
  eq(S.filter(c.items, 'pull').map(i => i.name), ['review']);
  eq(S.filter(c.items, 'zzz'), []);
  eq(S.insert('/rev  the API', { start: 0, end: 4 }, 'review'), { value: '/review the API', caret: 8 });

  // The menu in a reply box.
  const d = window.document, prompt = d.getElementById('prompt'), posted = [];
  let harness = 'claude';
  const menu = S.create(prompt, { harness: () => harness, runId: () => 'run-1', post: m => posted.push(m) });
  const type = text => { prompt.value = text; prompt.setSelectionRange(text.length, text.length); prompt.dispatchEvent(new window.Event('input')); };
  // A key press as the reply box gets it: was it taken (default prevented), and did it still reach the box's own Enter handler?
  const key = k => { let reached = false; const own = () => { reached = true; }; prompt.addEventListener('keydown', own);
    const e = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); prompt.dispatchEvent(e);
    prompt.removeEventListener('keydown', own); return { prevented: e.defaultPrevented, reached }; };
  const rows = () => [...d.querySelectorAll('.slash-item')].map(r => ({ name: r.dataset.name, selected: r.getAttribute('aria-selected') === 'true', desc: r.querySelector('.slash-desc')?.textContent || '' }));
  menu.setReported(reported);
  type('/');
  assert.equal(posted.length, 1, 'the first "/" asks the host for the descriptions');
  assert.equal(posted[0].type, 'slashCommands');
  assert.equal(menu.open(), true);
  menu.setDescribed({ seq: posted[0].seq, commands: described });
  eq(rows().map(r => r.name), ['compact', 'context', 'review', 'deploy', 'mcp__github__pr', 'frontend:design']);
  assert.equal(rows()[0].desc, 'Free up context by summarizing the conversation so far', 'each item says what it does');
  assert.equal(rows()[0].selected, true);
  type('/co');
  eq(rows().map(r => r.name), ['compact', 'context']);
  assert.equal(key('ArrowDown').prevented, true);
  eq(rows().map(r => r.selected), [false, true]);
  key('ArrowDown');
  eq(rows().map(r => r.selected), [true, false], 'arrows wrap');
  key('ArrowUp');
  const enter = key('Enter');
  assert.equal(enter.prevented && !enter.reached, true, 'Enter picks instead of sending');
  assert.equal(prompt.value, '/context ');
  assert.equal(menu.open(), false, 'a pick closes the menu; typing on is the arguments');
  type('/context now'); assert.equal(menu.open(), false);
  type('/co'); key('ArrowDown'); type('/'); type('/c');
  eq(rows().map(r => r.selected).slice(0, 2), [true, false], 'a new search starts at its best match');
  type('/rev'); eq(rows().map(r => r.name), ['review']);
  key('Tab'); assert.equal(prompt.value, '/review ');
  type('/d'); assert.equal(menu.open(), true);
  const esc = key('Escape'); assert.equal(esc.prevented, true); assert.equal(menu.open(), false, 'Esc closes');
  type('/de'); assert.equal(menu.open(), false, 'and it stays closed while that command is typed');
  type(''); type('/de'); assert.equal(menu.open(), true, 'a new message opens it again');
  // No match: a note, and Enter sends the text as written.
  type('/zzz');
  assert.equal(rows().length, 0);
  assert.match(d.querySelector('.slash-note').textContent, /No command matches \/zzz/);
  const send = key('Enter'); assert.equal(send.prevented, false, 'Enter is left to the reply box');
  // Codex: no commands offered, and the menu says why.
  harness = 'codex-app'; menu.reset(); type('/');
  assert.equal(rows().length, 0);
  assert.match(d.querySelector('.slash-note').textContent, /Codex runs its \/ commands only in its own terminal/);
  harness = 'generic'; menu.reset(); type('/'); assert.equal(menu.open(), false, 'a generic program gets no menu');
  // The New Agent composer: the chosen harness's menu, as in the reply box, once an account and a folder are chosen.
  const form = (harness, more) => ({ routing: 'manual', harness, account: 'acct-1', repo: '/repo', ...more });
  for (const h of ['claude', 'codex-app', 'opencode', 'opencode-serve']) assert.equal(S.composerHarness('agent', form(h)), h, h);
  assert.equal(S.composerHarness('agent', form('codex-app', { routing: 'auto' })), undefined, 'Auto routing has no harness yet');
  assert.equal(S.composerHarness('overseer', form('claude')), undefined, "Overseer's own conversation has none");
  assert.equal(S.composerHarness('agent', form('claude', { repo: '' })), undefined, 'no folder chosen');
  assert.equal(S.composerHarness('agent', form('codex-app', { account: '' })), undefined, 'no account chosen');
  harness = S.composerHarness('agent', form('opencode-serve')); menu.reset(); type('/');
  assert.equal(rows().length, 0);
  assert.match(d.querySelector('.slash-note').textContent, /OpenCode's \/ commands do not run through Overseer yet/);
  console.log('PASS the New Agent composer gets the chosen harness\'s "/" menu: Claude Code\'s commands, or Codex\'s and OpenCode\'s note');
  console.log('PASS the "/" menu lists the harness\'s own commands with descriptions, filters, and picks by keyboard');
} finally { dom.window.close(); }
