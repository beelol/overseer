// AC-254: the agents at their end not reviewed yet are a group at the top of the
// Agents hierarchy, beside Needs you and drawn as it is: a header with the plain number, one row per
// agent with its unreviewed mark, its state and how long ago it ended, failed first, then the newest.
// A click opens the agent (its review), the row leaves once reviewed, and the group goes when empty.
// Needs you stays as it was. Run: node test/unit/review-at-top.js
const path = require('path');
const Module = require('module');
const strict = require('assert');
// Every check counted, so the count printed is the count run.
let checks = 0;
const assert = new Proxy(strict, { get: (a, k) => typeof a[k] === 'function' ? (...x) => { checks++; return a[k](...x); } : a[k] });
const root = path.resolve(__dirname, '../..');

class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
class MarkdownString { constructor(value) { this.value = value; } appendMarkdown(t) { this.value += t; } }
class EventEmitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
class ThemeColor { constructor(id) { this.id = id; } }
const vscode = { TreeItem, MarkdownString, EventEmitter, ThemeIcon, ThemeColor, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: x => x, joinPath: (b, ...m) => ({ path: [b.path, ...m].join('/') }) }, workspace: { getConfiguration: () => ({ get: (k, d) => d }) } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const views = require(path.join(root, 'extension/src/views.js'));
Module._load = load;
const Rollup = require(path.join(root, 'extension/media/rollup.js'));

const now = Date.now(), min = 60000;
const task = (id, title, repo) => ({ id, title, repo_root: repo, workspace_id: 'w-' + id, created_ms: now - 90 * min });
const run = (id, status, extra = {}) => ({ id, task_id: id, harness: 'claude', status, created_ms: now - 60 * min, workspace_id: 'w-' + id, title: id, ...extra });
// Two need you, three finished and not reviewed (one failed), one reviewed, one at work.
const state = {
  tasks: [task('ask1', 'Write the changelog', '/r/site'), task('ask2', 'Run the tests', '/r/notes'), task('header', 'Site header', '/r/site'), task('footer', 'Site footer', '/r/site'),
    task('backup', 'Notes backup', '/r/notes'), task('seen', 'Notes search', '/r/notes'), task('busy', 'Notes export', '/r/notes')],
  runs: [run('ask1', 'waiting_for_user', { attention: { kind: 'permission', tool: 'Write', request_id: 'q1' } }), run('ask2', 'waiting_for_user', { attention: { kind: 'question', request_id: 'q2' } }),
    run('header', 'completed', { ended_ms: now - 20 * min }), run('footer', 'completed', { ended_ms: now - 5 * min }), run('backup', 'failed', { ended_ms: now - 120 * min }),
    run('seen', 'completed', { ended_ms: now - 2 * min }), run('busy', 'running')],
  workspaces: [], profiles: [], turns: {},
};
const reviewed = new Map([['seen', now - min]]);
const model = new views.Model({ request: async () => state });
model.state = model.all = state;
const agents = new views.AgentsProvider(model, undefined, undefined, {
  attention: () => Rollup.attention(model.state), toReview: () => Rollup.toReview(model.state, reviewed), reviewed: () => reviewed });
const top = () => agents.rows();
const section = (rows, id) => rows.find(n => n.item.id === id);

// The two groups, at the top, Needs you first.
let rows = top();
assert.deepStrictEqual(rows.slice(0, 2).map(n => n.item.id), ['section:needs', 'section:review'], 'Needs you, then To review, above the repositories');
assert.deepStrictEqual(rows.slice(2).map(n => n.item.id).sort(), ['repo:/r/notes', 'repo:/r/site'], 'the repositories follow, as before');
const needs = section(rows, 'section:needs'), review = section(rows, 'section:review');
// Needs you is unchanged (owner).
assert.strictEqual(needs.item.label, 'Needs you');
assert.strictEqual(needs.item.description, '2');
assert.deepStrictEqual([needs.item.iconPath.id, needs.item.iconPath.color.id], ['bell-dot', 'charts.orange']);
// To review mirrors it: a label, the plain number, an icon in a theme colour, expanded, no other count.
assert.strictEqual(review.item.label, 'To review');
assert.strictEqual(review.item.description, '3', 'the header shows the plain number, as Needs you does');
assert.deepStrictEqual([review.item.iconPath.id, review.item.iconPath.color.id], ['sparkle', 'charts.green'], 'the To review filter\'s icon, in the to-review mark\'s theme colour');
assert.strictEqual(review.item.collapsibleState, needs.item.collapsibleState, 'expanded like Needs you');
assert.strictEqual(review.item.accessibilityInformation.label, 'To review, 3');
assert.strictEqual(review.item.contextValue, 'section-review');

// Its rows: failed first, then the newest; each with its mark, state and time since it ended.
let list = agents.rows(review);
assert.deepStrictEqual(list.map(n => n.item.label), ['Notes backup', 'Site footer', 'Site header'], 'failed first, then the newest; the reviewed one and the working one are not listed');
assert.deepStrictEqual(list.map(n => n.item.description), ['Failed · 2h', 'Done · 5m', 'Done · 20m']);
assert.deepStrictEqual(list.map(n => n.item.id), ['review:backup', 'review:footer', 'review:header'], 'ids of their own, apart from the agents\' rows');
for (const n of list) {
  assert.strictEqual(n.item.collapsibleState, undefined, 'a row with nothing under it');
  assert.deepStrictEqual(n.item.command, { command: 'overseer.selectRun', title: 'Open', arguments: [n.run.id] }, 'a click opens the agent, which opens its review and clears its mark');
  assert.deepStrictEqual(n.item.resourceUri, { scheme: 'overseer-agent', path: '/' + n.run.id }, 'the agent\'s own decoration: its unreviewed mark');
  assert.strictEqual(n.item.contextValue, 'review');
  assert.strictEqual(n.parent, review);
  assert.strictEqual(agents.getParent(n), review);
}
assert.match(list[0].item.accessibilityInformation.label, /^To review: Notes backup, failed, ended 2h ago$/, 'named by its group first, as the header is');
assert.match(list[1].item.tooltip, /^Site footer\nDone, to review · site$/);
// The unreviewed mark (AC-254) on those rows: ✦ for done work, a coloured ✕ for a failure.
const mark = id => agents.decorations.provideFileDecoration({ scheme: 'overseer-agent', path: '/' + id });
assert.strictEqual(mark('footer').badge, '✦');
assert.strictEqual(mark('backup').badge, '✕');
assert.strictEqual(mark('backup').color.id, 'charts.red');
// The agents keep their rows in their repositories too.
const site = agents.rows(section(rows, 'repo:/r/site')).map(n => n.item.label);
assert.ok(site.includes('Site header') && site.includes('Site footer'), site);

// Opening one review (selectRunNow marks it reviewed): its row leaves the group, the rest stay.
const signature = agents.signature();
reviewed.set('footer', now);
assert.notStrictEqual(agents.signature(), signature, 'the list redraws when a mark clears');
rows = top();
list = agents.rows(section(rows, 'section:review'));
assert.deepStrictEqual(list.map(n => n.item.label), ['Notes backup', 'Site header']);
assert.strictEqual(section(rows, 'section:review').item.description, '2');
assert.strictEqual(section(rows, 'section:needs').item.description, '2', 'Needs you does not move');
assert.strictEqual(mark('footer').badge, '✓', 'the reviewed one is the plain ✓ in its repository');

// All reviewed: the group disappears; Needs you stays.
reviewed.set('header', now); reviewed.set('backup', now);
assert.deepStrictEqual(top().map(n => n.item.id).sort(), ['repo:/r/notes', 'repo:/r/site', 'section:needs'], 'no To review group when nothing is left to review');

// A search or a filter shows neither group (as Needs you), only the matching agents.
reviewed.delete('header');
agents.statusFilter = 'review'; agents.refresh();
assert.ok(!top().some(n => n.section), 'the To review filter lists the agents themselves, without the groups');
agents.statusFilter = 'all'; agents.refresh();
assert.deepStrictEqual(top().slice(0, 2).map(n => n.item.id), ['section:needs', 'section:review']);

console.log(`review at the top: ${checks} checks passed`);
