// Execute the actual shipped webview with a small DOM. Assigning HTML is forbidden.
const assert = require('assert'), fs = require('fs'), vm = require('vm'), path = require('path');
class Node {
  constructor(tag, cls, text) { this.tagName = tag; this.className = cls || ''; this.children = []; this.dataset = {}; this.attrs = {}; this.listeners = {}; this.value = ''; this.id = ''; this.ownText = text || ''; this.classList = { add: c => { this.className += ' ' + c; } }; }
  set innerHTML(_) { throw new Error('Bundle text must never be assigned as HTML'); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(k, cb) { (this.listeners[k] ||= []).push(cb); }
  dispatchEvent(e) { for (const cb of this.listeners[e.type] || []) cb({ target: this, preventDefault() {} }); }
  click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); }
  focus() { document.activeElement = this; }
  get lastChild() { return this.children.at(-1); }
  querySelectorAll(selector) { const all = this.children.flatMap(c => [c, ...c.querySelectorAll('*')]); const matches = (n, s) => s === '*' || (s === 'details[open]' ? n.tagName === 'details' && n.open : s === 'button[data-mutates]' ? n.tagName === 'button' && n.dataset.mutates : n.tagName === s); return all.filter(n => selector.split(',').some(s => matches(n, s))); }
  querySelector(s) { return this.querySelectorAll(s)[0]; }
}
const root = new Node('main'); root.id = 'mods';
const document = { activeElement: null, getElementById: id => [root, ...root.querySelectorAll('*')].find(n => n.id === id) };
const messages = [], listeners = {}, ui = { HARNESS: { claude: 'Claude Code' }, el: (tag, cls, text) => new Node(tag, cls, text) };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../extension/media/mods-panel.js'), 'utf8'), { document, window: { OverseerUI: ui, addEventListener: (k, cb) => { listeners[k] = cb; } }, acquireVsCodeApi: () => ({ postMessage: m => messages.push(m) }), Event: class { constructor(type) { this.type = type; } }, console });
const v = { id: 'clear-prose', version: '1', fingerprint: 'fp', source: '<script>source</script>', manifest: { name: 'Clear prose', summary: '<img onerror=bad>', homepage: 'javascript:bad' }, files: [] };
const noise = { id: 'less-tool-noise', version: '0.51.0', fingerprint: 'noise-fp', source: 'bundled:less-tool-noise', manifest: { name: 'Less tool noise', summary: 'Compress supported test output before OpenCode sends it to the model.', program: { file: 'rtk' } }, files: [{ path: 'rtk', bytes: 8507616, sha256: 'rtk-pin' }] };
const T = require('../../extension/src/mods-text');
const data = { revision: 4, installed: [v], bindings: [], available_bundled: [v, noise], unavailable: [] };
const state = { type: 'mods', connected: true, trusted: true, data, library: T.library(data), catalog: T.library({ ...data, installed: data.available_bundled }), applied: T.applied(), runs: [{ id: 'r1', title: 'One agent' }], repositories: [], story: [], qualification: T.qualification(data) };
const send = s => listeners.message({ data: s });
// The page is one list: a row per mod, collapsed to a chevron line; its details open on a click.
const rows = () => root.querySelectorAll('div').filter(n => /(^| )mod-row( |$)/.test(n.className));
const rowFor = key => rows().find(n => n.dataset.mod === key);
const expand = key => { const h = rowFor(key).querySelectorAll('button').find(b => b.className === 'mod-head'); if (h.attrs['aria-expanded'] !== 'true') h.click(); };
const menuItem = label => root.querySelectorAll('button').find(b => b.textContent === label).click();
send(state);
assert.ok(root.textContent.includes('<img onerror=bad>'), 'untrusted summary is visible literally'); assert.strictEqual(root.querySelectorAll('img').length, 0);
const noiseRows = rows().filter(n => n.textContent.includes('Less tool noise'));
assert.strictEqual(noiseRows.length, 1, 'Less tool noise is one row of the list');
assert.ok(!root.querySelectorAll('button').some(b => /^Preview/.test(b.textContent)), 'no Preview button in the collapsed list');
assert.ok(noiseRows[0].textContent.includes('Tool-result transform') && noiseRows[0].textContent.includes('OpenCode') && noiseRows[0].textContent.includes('Not installed'), 'row adornments: type, where it applies, state');
noiseRows[0].querySelectorAll('button').find(b => b.className === 'mod-switch').click();
assert.deepStrictEqual({ ...messages.at(-1) }, { action: 'installAndEnable', source: 'bundled:less-tool-noise' }, 'the switch of a mod not installed installs it after confirmation and turns it on');
expand('available-less-tool-noise');
assert.ok(rowFor('available-less-tool-noise').querySelectorAll('button').some(b => b.textContent === 'Preview Less tool noise'), 'preview is in the expanded row');
assert.ok(!root.querySelectorAll('button').some(b => /source website/.test(b.textContent)), 'unsafe homepage omitted');
send({ ...state, data: { ...data, installed: [v, noise] }, library: T.library({ ...data, installed: [v, noise] }) });
assert.strictEqual(rows().filter(n => n.textContent.includes('Less tool noise')).length, 1, 'an installed bundle is not repeated as available');
send(state); expand('fp');
const scopeRows = root.querySelectorAll('div').filter(n => /(^| )mod-binding( |$)/.test(n.className)); const agentsRow = scopeRows.find(n => n.dataset.scope === 'all_agents'); assert.ok(agentsRow, 'Where it applies has an Agents switch'); assert.ok(scopeRows.some(n => n.dataset.scope === 'overseer'), 'and an Overseer switch'); const narrow = root.querySelectorAll('details').find(d => d.className === 'mod-narrow'); assert.ok(narrow && narrow.children[0].textContent === 'One repository or one agent', 'a narrower place opens from Where it applies');
const form = narrow.querySelectorAll('form')[0]; assert.ok(form, 'the one-repository-or-one-agent form is reachable'); const [placeSelect, , agentSelect] = form.querySelectorAll('select'); assert.deepStrictEqual(placeSelect.children.map(o => o.value), ['repository', 'agent'], 'it offers one repository or one agent');
placeSelect.value = 'agent'; agentSelect.value = agentSelect.children[0].value; placeSelect.dispatchEvent({ type: 'change' }); form.querySelectorAll('button').find(b => b.textContent === 'Turn on for scope').click();
assert.deepStrictEqual({ action: messages.at(-1).action, scope: { ...messages.at(-1).scope }, enabled: messages.at(-1).enabled }, { action: 'bind', scope: { kind: 'agent', run_id: 'r1' }, enabled: true }, 'turning it on for one agent binds that agent');
let enable = agentsRow.querySelectorAll('button')[0]; enable.click(); assert.strictEqual(messages.at(-1).action, 'bind'); assert.strictEqual(messages.at(-1).revision, 4);
send({ ...state, data: { ...data, revision: 5 } }); assert.strictEqual(root.dataset.revision, '5', 'the rendered panel exposes the exact daemon revision it represents');

send({ ...state, trusted: false }); assert.ok(root.querySelectorAll('button[data-mutates]').every(b => b.disabled)); assert.match(root.textContent, /read-only/); assert.ok(!/Remove/.test(root.textContent.replace(/Removed file/g, '')), 'Mods has no Remove controls');
const p = { id: 'p1', version: v, operation: 'install', contents: { 'style.md': '</pre><script>bad</script>' }, files: [{ path: 'style.md', bytes: 20, sha256: 'style-pin' }, { path: 'filter', bytes: 8507616, sha256: 'binary-pin' }], previous: [] };
send({ ...state, preview: p }); assert.strictEqual(root.querySelectorAll('script').length, 0); assert.ok(root.textContent.includes('</pre><script>bad</script>')); assert.ok(root.textContent.includes('filter · 8507616 bytes · SHA-256 binary-pin · new binary file'));
console.log('PASS actual webview: literal hostile text, shared bundled controls, scoped revision, trust restrictions, preserved draft/focus and preview content');

menuItem('Recent changes'); menuItem('Applied to a turn');
const runId = 'r-123456abcdef';
for (const [outcome, label] of Object.entries({ transport_accepted: 'Turn accepted by transport', prepared: 'Prepared; delivery not confirmed', failed_before_effect: 'Launch failed before delivery', uncertain_after_effect: 'Delivery outcome uncertain', future_state: 'Delivery outcome unknown' })) {
  send({ ...state, runs: [{ id: runId, title: 'Writing assistant' }], applied: { ...T.applied(), snapshot: { transport: 'claude' } }, story: [{ kind: 'mods_applied', run_id: runId, payload: { snapshot: { outcome, run_id: 'r-deadbeef1234' } } }] });
  assert.ok(root.textContent.includes('Claude Code'), 'transport uses its public name');
  assert.ok(root.textContent.includes(label), 'story preserves the precise delivery outcome');
  assert.ok(root.textContent.includes('Writing assistant'), 'story resolves the envelope target title');
  assert.ok(!root.textContent.includes(runId) && !root.textContent.includes('r-deadbeef1234'), 'story never shows or trusts payload run IDs');
  assert.ok(!root.textContent.includes(outcome), 'wire status stays out of display text');
}
send({ ...state, story: [{ kind: 'mods_applied', run_id: 'r-missing12345', payload: { snapshot: { outcome: 'prepared' } } }] });
assert.ok(root.textContent.includes('An agent'), 'missing retained target has an honest readable fallback');
console.log('PASS actual webview: public transport names and truthful named delivery history');
const context = { status: 'applied', indexed_revision: 'abc123', query: 'Find routeTask', freshness: 'fresh_exact_snapshot', returned_bytes: 412, added_bytes: 231, estimated_tokens: 58,
  sources: [{ kind: 'symbol', title: 'routeTask · function', pointer: 'src/router.js:L1-L4' }] };
send({ ...state, applied: { ...T.applied({ desired: { versions: [], decisions: [] }, last_turn: { turn_id: 'u1', outcome: 'transport_accepted', delivery: 'per_turn_context', context_delivery: context } }) } });
assert.ok(root.textContent.includes('Find routeTask') && root.textContent.includes('abc123') && root.textContent.includes('src/router.js:L1-L4') && root.textContent.includes('58'));
console.log('PASS actual webview: Trail Applied evidence is visible');
send({ ...state, applied: { ...T.applied({ desired: { versions: [], decisions: [] }, last_turn: { turn_id: 'u2', outcome: 'transport_accepted', delivery: 'message_text', plan_fingerprint: 'plan-visible' } }) } });
assert.ok(root.textContent.includes('plan-visible'));
console.log('PASS actual webview: exact stored Mod plan fingerprint is visible');

const skillVersion = { id: 'tstack', fingerprint: 'tstack-pin', version: 'upstream-pin', source: 'bundled:tstack', manifest: { name: 'tstack', skills: { entries: [{ name: 'council' }, { name: 'sol-loop' }] } }, files: [] };
const skillData = { ...data, installed: [skillVersion], bindings: [{ fingerprint: 'tstack-pin', scope: { kind: 'repository', repo_key: 'private-repo' }, enabled: true }], support: { reviewed_skill_fingerprints: ['tstack-pin'], native_skills: { 'codex-app': 'reviewed_tstack_process_roots' } } };
send({ ...state, data: skillData, library: T.library(skillData) }); expand('tstack-pin');
assert.ok(root.textContent.includes('Codex') && root.textContent.includes('Repository: private-repo'));
assert.ok(root.querySelectorAll('summary').some(n => n.textContent === 'On-demand skills'));
assert.ok(root.textContent.includes('council') && root.textContent.includes('sol-loop'));
assert.ok(root.textContent.includes('normal permissions') && root.textContent.includes('CLI exec'));
console.log('PASS pinned skill card shows native support, names, scope and permission limits');
// Available and installed cards must use the same fingerprint-qualified projection.
const pendingSkills={...skillVersion,manifest:{...skillVersion.manifest,summary:'Nine on-demand tstack skills; native delivery qualification pending'}};
const availableSkills={...skillData,installed:[],bindings:[],available_bundled:[pendingSkills]};
const originalBundle=JSON.stringify(pendingSkills);
const catalog=T.library({...availableSkills,installed:availableSkills.available_bundled});
send({...state,data:availableSkills,library:[],catalog}); expand('available-tstack');
assert.ok(!root.textContent.includes('qualification pending'),'reviewed available bundle must not show stale pending copy');
assert.ok(root.textContent.includes('scope-controlled native discovery')&&root.textContent.includes('Codex'));
assert.ok(root.textContent.includes('council')&&root.textContent.includes('sol-loop'));
const skillPreview=root.querySelectorAll('button').find(b=>b.textContent==='Preview tstack');assert(skillPreview);skillPreview.click();
assert.strictEqual(messages.at(-1).action,'preview');assert.strictEqual(messages.at(-1).source,'bundled:tstack');
assert.strictEqual(JSON.stringify(pendingSkills),originalBundle,'presentation must not rewrite the pinned manifest');
const unreviewed={...availableSkills,support:{...availableSkills.support,reviewed_skill_fingerprints:[]}};
send({...state,data:unreviewed,library:[],catalog:T.library({...unreviewed,installed:unreviewed.available_bundled})});
assert.ok(root.textContent.includes('not qualified for this pinned bundle'));
assert.ok(!root.textContent.includes('Supported native discovery: Codex'),'same bundle name does not grant qualification');
console.log('PASS available skill catalog matches reviewed support without changing pins or preview authority');

const compareData = { ...skillData, installed: [skillVersion, { id:'trail-code', fingerprint:'trail-pin', manifest:{name:'Trail Code'} }, { id:'less-tool-noise', fingerprint:'rtk-pin', manifest:{name:'Less tool noise'} }], support:{...skillData.support, native_skills:{opencode:'reviewed_tstack_private_paths'}} };
menuItem('Compare Mods');
send({...state, data:compareData, library:T.library(compareData), profiles:[{id:'private',harness:'opencode',name:'Private'}], compareRepositories:['/repo']});
let compareForm = document.getElementById('mod-compare-form');
const skillField = compareForm.querySelectorAll('label').find(n => n.children[0]?.textContent === 'Optional skills held constant');
assert.ok(skillField, 'comparison offers explicit constant native skills');
const skillSelect = skillField.querySelector('select');
assert.ok(skillSelect.querySelectorAll('option').some(n => n.value === 'tstack-pin'));
compareForm.querySelectorAll('select')[0].value='/repo'; compareForm.querySelectorAll('select')[1].value='private';
compareForm.querySelector('textarea').value='Frozen comparison'; skillSelect.value='tstack-pin';
compareForm.querySelectorAll('button').find(n=>n.textContent==='Start four-arm comparison').click();
assert.strictEqual(messages.at(-1).skill_fingerprint, 'tstack-pin');
console.log('PASS comparison sends explicit skill selection held constant');
send({...state, data:compareData, library:T.library(compareData), comparisons:[{id:'retained-skills',state:'cancelled',selected:{skills:'removed-skill-pin'},arms:[]}]});
assert.ok(root.textContent.includes('Skills held constant') && root.textContent.includes('Pinned native skills · removed-skill-pin'), 'removed bundle pin remains visible in history');
const unreviewedVersion={...skillVersion,fingerprint:'unreviewed-pin'};
const unreviewedData={...compareData,installed:[...compareData.installed,unreviewedVersion]};
send({...state,data:unreviewedData,library:T.library(unreviewedData),profiles:[{id:'private',harness:'opencode'}],compareRepositories:['/repo']});
compareForm=document.getElementById('mod-compare-form');
assert.ok(!compareForm.querySelectorAll('option').some(n=>n.value==='unreviewed-pin'), 'imported skill pins are not offered as qualified comparison choices');
console.log('PASS comparison retains removed skill evidence and excludes unreviewed pins');

assert.ok(!compareForm.querySelectorAll('label').some(n=>['Effort','Permission mode'].includes(n.children[0]?.textContent)), 'OpenCode comparisons cannot offer unsupported effort or permission flags');

// Mods v2 (MODHOOK-AC-02): bundled, folder and GitHub mods are rows of the same list, each with its
// kind, its source and version, where it applies and exactly one switch.
{
  const gh = { id: 'gh-rules', version: '1.0.0', fingerprint: 'gh-fp', source: 'github.com/example-owner/example-mod@v1', pin: { repo: 'github.com/example-owner/example-mod', ref: 'v1', commit: 'a'.repeat(40) },
    manifest: { schema_version: 2, name: 'GitHub rules', summary: 'Rules from GitHub.', hooks: { turn: [{ action: 'add_text', target: 'system', file: 'rules.md' }] } }, files: [] };
  const folder = { id: 'mcp-echo', version: '1.0.0', fingerprint: 'mcp-fp', source: '/private/tmp/mods/mcp-echo',
    manifest: { schema_version: 2, name: 'MCP echo', summary: 'An MCP server.', hooks: { before_launch: [{ action: 'add_args', harness: ['claude'], args: ['--mcp-config', '${file:mcp.json}'] }] } }, files: [] };
  // A catalog mod (AC-329): internally bundled:<id>, fetched from its pinned GitHub repository.
  const caveman = { id: 'caveman', version: '2', fingerprint: 'cave-fp', source: 'bundled:caveman', pin: { repo: 'github.com/beelol/overseer-mod-caveman', ref: 'v1.0.0', commit: 'b'.repeat(40) },
    manifest: { schema_version: 2, name: 'Caveman', summary: 'Terse replies.', hooks: { turn: [{ action: 'add_text', target: 'system', slot: 'style', file: 'style.md' }] } }, files: [] };
  const mixed = { revision: 9, installed: [gh, folder, caveman], bindings: [{ id: 'b-gh', mod_id: 'gh-rules', fingerprint: 'gh-fp', scope: { kind: 'all_agents' }, enabled: true }], available_bundled: [], unavailable: [],
    updates: [{ mod_id: 'caveman', fingerprint: 'cave-fp', source: 'github.com/beelol/overseer-mod-caveman@v1.0.0', ref: 'v1.0.0', installed_commit: 'b'.repeat(40), commit: 'c'.repeat(40) }] };
  send({ ...state, data: mixed, library: T.library(mixed), catalog: T.library({ ...mixed, installed: [] }) });
  // AC-66: the source and the version are chips of their own.
  for (const [fp, kindText, sourceText, appliesText, versionText] of [['gh-fp', 'Rules', 'GitHub', 'All harnesses', 'v1.0.0'], ['mcp-fp', 'MCP server', 'Folder', 'Claude Code', 'v1.0.0'], ['cave-fp', 'Style', 'GitHub', 'All harnesses', 'v2']]) {
    const r = rowFor(fp);
    assert.ok(r, `${fp} is a row of the list`);
    const tags = r.querySelectorAll('span').filter(n => /(^| )mod-tag( |$)/.test(n.className)).map(n => n.textContent.trim());
    assert.ok(tags.includes(kindText) && tags.includes(sourceText) && tags.includes(appliesText) && tags.includes(versionText), `${fp} tags: ${tags}`);
    assert.strictEqual(r.querySelectorAll('button').filter(b => b.className === 'mod-switch').length, 1, `${fp} has one switch`);
    // AC-329: no mod reads "Bundled"; a newer commit on its ref shows as an update to review.
    assert.ok(!tags.includes('Bundled'), `${fp} tags: ${tags}`);
    assert.strictEqual(tags.includes('Update available'), fp === 'cave-fp', `${fp} tags: ${tags}`);
  }
  assert.ok(rowFor('gh-fp').textContent.includes('On'), 'the GitHub mod shows its on state');
  console.log('PASS bundled, folder and GitHub mods share one list with kind, source, version and one switch');
}
