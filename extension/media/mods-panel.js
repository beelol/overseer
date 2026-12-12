// All bundle and story text is built as text nodes. No mod supplies HTML or scripts.
(function () {
  const vscode = acquireVsCodeApi(), ui = window.OverseerUI, el = ui.el, root = document.getElementById('mods');
  let state, busy = false;
  const post = message => { if (!message) return; if (message.action === 'link') { vscode.postMessage(message.kind === 'openPath' ? { action: 'openPath', path: message.path } : message.kind === 'openEvals' ? { action: 'openEvals', skill: message.skill } : message); return; } busy = true; root.setAttribute('aria-busy', 'true'); root.querySelectorAll('button[data-mutates]').forEach(b => { b.disabled = true; }); vscode.postMessage(message); };
  const line = (text, cls = 'mod-note') => el('p', cls, text);
  function button(label, message, mutate = false, primary = false) {
    const b = el('button', 'btn' + (primary ? ' primary' : ''), label); b.type = 'button';
    if (typeof message !== 'function') b.id = ['mod', message.action, message.bindingId || message.fingerprint || message.previewId || message.source || message.skill || message.runId || 'library', label].join('-').replace(/[^a-zA-Z0-9_-]/g, '-');
    if (mutate) { b.dataset.mutates = 'true'; b.disabled = busy || !state.trusted || !state.connected; }
    b.addEventListener('click', () => post(typeof message === 'function' ? message() : message)); return b;
  }
  function field(label, input) { const row = el('label', 'mod-field'); row.append(el('span', null, label), input); return row; }
  function select(options, selected) { const n = el('select'); for (const [value, label] of options) { const o = el('option', null, label); o.value = value; o.selected = value === selected; n.append(o); } return n; }
  function check(label, checked = false) { const n = el('input'); n.type = 'checkbox'; n.checked = checked; const f = field(label, n); f.classList.add('mod-check'); return { node: f, input: n }; }
  function section(title) { const n = el('section', 'mod-section'); n.append(el('h2', null, title)); return n; }
  function details(label, body) { const d = el('details'); d.append(el('summary', null, label), body); return d; }
  function facts(pairs) { const dl = el('dl', 'mod-facts'); for (const [k, v] of pairs) { dl.append(el('dt', null, k), el('dd', null, String(v ?? 'Unknown'))); } return dl; }
  function bindingForm(version, { builtin = false } = {}) {
    const form = el('form', 'mod-binding-form'); form.dataset.fingerprint = version.fingerprint; form.setAttribute('aria-label', `Enable ${version.name} for a scope`);
    const scope = select([['all_agents', 'All agents (excludes Overseer and watchers)'], ['repository', 'Repository'], ['watchers', 'Watchers'], ['agent', 'One agent'], ['overseer', 'Overseer']], 'all_agents');
    const repo = select([...new Set([state.repoKey, ...(state.repositories || [])].filter(Boolean))].map(k => [k, k]));
    const run = select((state.runs || []).map(r => [r.id, r.title]), state.runId);
    const repoField = field('Repository identity', repo), runField = field('Agent', run);
    const update = () => { repoField.hidden = scope.value !== 'repository'; runField.hidden = scope.value !== 'agent'; }; scope.addEventListener('change', update); update();
    form.append(field('Scope', scope), repoField, runField);
    const required = check('Require delivery before launching'), locked = check('Lock this binding against narrower overrides'); if (!builtin) form.append(required.node); form.append(locked.node);
    const filter = details('Exact harness, account and model filters', el('div', 'mod-filters'));
    const inputs = {};
    for (const [k, label] of [['harnesses', 'Harness identifiers'], ['accounts', 'Shared account pool identifiers'], ['models', 'Model identifiers']]) { const input = el('input'); input.type = 'text'; input.placeholder = 'Any (empty)'; input.disabled = !state.trusted; inputs[k] = input; filter.lastChild.append(field(label + ' (one per comma)', input)); }
    filter.lastChild.append(line('Filters match exact identifiers. Local model selection remains unsupported.')); form.append(filter);
    const actions = el('div', 'mod-actions');
    const make = enabled => {
      const s = { kind: scope.value }; if (s.kind === 'repository') s.repo_key = repo.value; if (s.kind === 'agent') s.run_id = run.value;
      if ((s.kind === 'repository' && !s.repo_key) || (s.kind === 'agent' && !s.run_id)) { scope.focus(); return null; }
      return { action: 'bind', revision: state.data.revision, fingerprint: version.fingerprint, scope: s, enabled, required: required.input.checked, locked: locked.input.checked, filters: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.split(',').map(s => s.trim()).filter(Boolean)])) };
    };
    const action = (label, enabled) => { const b = button(label, () => make(enabled), true, enabled); b.addEventListener('click', e => e.preventDefault()); return b; };
    actions.append(action('Turn on for scope', true), action('Turn off for scope', false)); for (const b of actions.querySelectorAll('button')) b.id = `mod-scope-${version.fingerprint}-${b.textContent.replace(/ /g, '-')}`; form.append(actions, line('A narrower scope overrides a broader one. Changes reach agents from their next turn.'));
    form.addEventListener('submit', e => e.preventDefault()); if (!state.trusted || !state.connected) form.querySelectorAll('input,select').forEach(i => { i.disabled = true; }); return form;
  }
  function skillDetails(row, version) {
    if (!version.skillSupport) return;
    row.append(line(version.skillSupport));
    const names = el('ul'); for (const name of version.skillNames || []) names.append(el('li', null, name));
    row.append(details('On-demand skills', names));
  }
  // One list of cards, like an extensions list without icons (AC-66):
  // each mod a card with its name prominent, one line of what it does under it, its chips bottom left
  // (kind, source, version, where it applies, on or off) and one on/off switch for all agents. A click
  // on the card opens its details: what it does, where it applies, its hooks, its files and
  // permissions, and its source and pin.
  const expanded = new Set(), extras = new Set();
  function tag(text, cls = '') { return el('span', ('mod-tag ' + cls).trim(), text); }
  function toggle(name, on, message, disabled) {
    const b = el('button', 'mod-switch'); b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!on));
    b.setAttribute('aria-label', `${name}: ${on ? 'on' : 'off'} for all agents`); b.title = on ? 'On for all agents. Click to turn off.' : 'Off. Click to turn on for all agents.';
    b.append(el('span', 'mod-switch-knob'));
    if (message) { b.dataset.mutates = 'true'; b.disabled = busy || !state.trusted || !state.connected || !!disabled; b.addEventListener('click', () => post(typeof message === 'function' ? message() : message)); }
    else b.disabled = true;
    return b;
  }
  /** "GitHub · v1.0.0" is two chips: where it comes from, and its version. */
  function originChips(origin) {
    const [source, ...rest] = String(origin || '').split(' · ');
    return [...(source ? [tag(source, 'mod-source')] : []), ...(rest.length ? [tag(rest.join(' · '), 'mod-version')] : [])];
  }
  function row(key, { name, summary, kind, applies, origin, stateText, on, switchMessage, unavailable, builtin, fingerprint, update, body }) {
    const r = el('div', builtin ? 'mod-row mod-builtin' : 'mod-row'); r.dataset.mod = key; if (builtin) r.dataset.builtin = key; if (fingerprint) r.dataset.fingerprint = fingerprint;
    r.setAttribute('role', 'listitem');
    const isOpen = expanded.has(key); r.dataset.open = isOpen ? '1' : '0';
    const line1 = el('div', 'mod-line');
    const head = el('button', 'mod-head'); head.type = 'button'; head.id = ('mod-head-' + key).replace(/[^a-zA-Z0-9_-]/g, '-'); head.setAttribute('aria-expanded', String(isOpen));
    head.title = isOpen ? 'Hide the details' : 'Show the details';
    const text = el('span', 'mod-text'); text.append(el('span', 'mod-name', name), el('span', 'mod-summary', summary || ''));
    const tags = el('span', 'mod-tags'); tags.append(tag(kind, 'mod-kind'), ...originChips(origin), tag(applies, 'mod-applies'), tag(stateText, on ? 'mod-on' : 'mod-off'), ...(update ? [tag('Update available', 'mod-update')] : []));
    const more = el('span', 'mod-more'), moreLabel = el('span', 'mod-more-label', isOpen ? 'Hide details' : 'Details');
    const chevron = el('span', 'codicon codicon-chevron-right mod-chevron'); chevron.setAttribute('aria-hidden', 'true');
    more.append(moreLabel, chevron);
    const foot = el('span', 'mod-foot'); foot.append(tags, more);
    head.append(text, foot);
    const bodyNode = el('div', 'mod-body'); bodyNode.hidden = !isOpen;
    let built = isOpen;
    head.addEventListener('click', () => {
      const next = bodyNode.hidden; bodyNode.hidden = !next; head.setAttribute('aria-expanded', String(next)); r.dataset.open = next ? '1' : '0';
      head.title = next ? 'Hide the details' : 'Show the details'; moreLabel.textContent = next ? 'Hide details' : 'Details';
      if (next) { expanded.add(key); if (!built) { built = true; body?.(bodyNode); } } else expanded.delete(key);
    });
    line1.append(head, toggle(name, on, switchMessage, unavailable));
    if (isOpen) body?.(bodyNode);
    r.append(line1, bodyNode); return r;
  }
  /** One titled part of a mod's details. */
  function part(title, ...nodes) { const n = el('section', ['What it does', 'Source and pin'].includes(title) ? 'mod-part mod-wide' : 'mod-part'); n.append(el('h3', 'mod-sub', title), ...nodes.filter(Boolean)); return n; }
  // What each hook step does, in words (Mods v2 recipes and the older kinds).
  const HOOK_WHEN = { turn: 'Every turn', before_launch: 'Before the agent starts', after_turn: 'After every turn', session: 'Once per agent session',
    session_start: 'When a session starts', before_message: 'Before each message', tool_result: 'Each tool result', file_edited: 'When a file is edited',
    agent_end: 'When the agent ends', permission_request: 'When the agent asks for permission' };
  // A harness named once, in words: OpenCode's server transport is still OpenCode.
  const harnessNames = list => [...new Set((list || []).map(h => ui.HARNESS[h] || (h === 'opencode-serve' ? 'OpenCode' : h)))].join(', ');
  function hookLines(v) {
    const m = v.manifest || {}, out = [];
    for (const [when, steps] of Object.entries(m.hooks || {})) for (const step of Array.isArray(steps) ? steps : []) {
      const what = step.action === 'add_text' ? `adds ${step.file || 'text'} to the ${step.slot === 'style' ? 'prose style' : step.target || 'instructions'}`
        : step.action === 'add_args' ? `adds ${(step.args || []).filter(a => /^--/.test(a)).join(' ') || 'arguments'} to the harness command`
        : step.action === 'run' ? `runs ${step.program || step.file || 'a program'}${step.output === 'result' ? ' and shows the agent its output instead of the result' : ''}`
        : step.action === 'add_skills' ? `adds skills${step.source ? ` from ${step.source}` : ''} the agent loads when it needs them`
        : step.action === 'git_hook' ? `checks ${step.git_hook || 'git'} in the agent's repositories` : step.action || 'a step';
      const harness = (step.harness || []).length ? ` (${harnessNames(step.harness)})` : '';
      out.push(`${HOOK_WHEN[when] || when}: ${what}${harness}.`);
    }
    if (m.program) out.push('Tool results: transforms supported successful results before the model sees them; the exact original stays recoverable.');
    if (m.context) out.push('Every turn: adds bounded, source-attributed context from a private snapshot of the workspace.');
    if (m.style && !m.hooks) out.push('Every turn: sets the prose style.');
    if (m.rules && !m.hooks) out.push('Every turn: adds its rules to the instructions.');
    return out;
  }
  // A hook mod's grant (daemon/src/mods/hooks.rs, grants) in words: what runs, how, and from where.
  function permissionWords(g) {
    if (g?.profile !== 'mods_v2_hooks') return JSON.stringify(g);
    const out = [(g.programs || []).length ? `Runs ${g.programs.join(', ')}: ${g.execution}.` : 'Runs no program of its own.'];
    if ((g.read_files || []).length) out.push(`Reads ${g.read_files.join(', ')}.`);
    for (const [name, s] of Object.entries(g.sources || {})) {
      const from = s.github ? `${s.github} at ${String(s.commit || '').slice(0, 12)}` : `${s.url} (SHA-256 ${String(s.sha256 || '').slice(0, 12)})`;
      out.push(`Source ${name}: ${from}, using ${(s.files || []).join(', ') || 'no files'}${s.unavailable ? `; unavailable here: ${s.unavailable}` : ''}.`);
    }
    // A recipe's build (R7): the exact package, Overseer's own pnpm and who may run install scripts.
    const b = g.build;
    if (b?.package) out.push(`Builds ${b.package.name} ${b.package.version} with Overseer's own pnpm ${b.pnpm}: ${b.installation}. Install scripts: ${(b.scripts || []).join(', ') || 'none'}.`);
    if (g.workspace) out.push(`Workspace: ${g.workspace}.`);
    return out.join(' ');
  }
  // The daemon's own words for each permission profile (daemon/src/mods/library.rs, preview permissions).
  const PERMISSION = { isolated_stdin_v1: 'Runs isolated, only on a qualified native result adapter: it reads the result on standard input.',
    isolated_workspace_snapshot_v1: 'Reads an exact private snapshot of the workspace and writes only its private index.' };
  function permissionLines(v) {
    const m = v.manifest || {}, profiles = [m.program?.permission_profile, m.context?.permission_profile].filter(Boolean);
    const out = profiles.map(p => `${p}: ${PERMISSION[p] || 'a pinned permission profile.'}`);
    if (Object.values(m.hooks || {}).flat().some(s => s?.action === 'run')) out.push('Runs a program of its own with the harness\'s normal permissions.');
    if (!out.length) out.push('No program of its own: it only adds text or arguments the harness reads.');
    return out;
  }
  function lines(items, cls) { const ul = el('ul', cls || 'mod-lines'); for (const t of items) ul.append(el('li', null, t)); return ul; }
  function filesList(files) { return lines((files || []).map(f => `${f.path} · ${f.bytes} bytes · ${String(f.sha256 || '').slice(0, 16)}${f.sha256 && f.sha256.length > 16 ? '…' : ''}`), 'mod-paths'); }
  function scopes(v, bindings, { builtin = false } = {}) {
    // Owner: two switches only, Agents and Overseer.
    const area = el('div', 'mod-scopes'); area.append(el('h3', 'mod-sub', 'Where it applies'));
    for (const [kind, label] of [['all_agents', 'Agents'], ['overseer', 'Overseer']]) {
      const b = bindings.find(x => x.scope && x.scope.kind === kind);
      const on = !!(b && b.enabled);
      const msg = b ? { action: 'bind', revision: state.data.revision, bindingId: b.id, fingerprint: v.fingerprint, enabled: !on }
        : { action: 'bind', revision: state.data.revision, fingerprint: v.fingerprint, scope: { kind }, enabled: true, required: false, locked: false, filters: { harnesses: [], accounts: [], models: [] } };
      const n = el('div', 'mod-binding'); n.dataset.scope = kind; n.dataset.enabled = String(on);
      const sw = toggle(`${v.name}, ${label}`, on, msg); sw.setAttribute('aria-label', `${on ? 'Turn off' : 'Turn on'}: ${v.name}, ${label}`);
      n.append(sw, el('span', 'mod-scope-label', label));
      area.append(n);
    }
    if (v.applies || v.harness) area.append(line(`Harnesses: ${v.applies || v.harness}.`));
    return area;
  }
  function builtinRow(v) {
    const allAgents = v.scopes.find(b => b.scope.kind === 'all_agents');
    return row(v.id, { name: v.name, summary: v.summary, kind: (v.kind || 'Mod'), origin: 'Built-in', applies: v.harness || v.applies || 'One harness', stateText: v.scopes.some(b => b.enabled) ? onLabel(v.scopes) : 'Off', on: !!allAgents?.enabled, builtin: true, fingerprint: v.fingerprint,
      switchMessage: allAgents ? { revision: state.data.revision, bindingId: allAgents.id, fingerprint: v.fingerprint, action: 'bind', enabled: !allAgents.enabled } : { action: 'bind', revision: state.data.revision, fingerprint: v.fingerprint, scope: { kind: 'all_agents' }, enabled: true },
      body: body => {
        body.append(part('What it does', line(v.summary, 'mod-lead'), line(v.promise)));
        body.append(scopes(v, v.scopes, { builtin: true }));
        body.append(part('Hooks', lines([`Before the agent starts: ${v.harness || 'the harness'} reads its own settings where they are.`])));
        const what = el('div', 'mod-what'); what.append(el('h3', 'mod-sub', 'Files and permissions'), line('Read in place; Overseer never copies, changes or writes them.'));
        for (const f of v.folders) {
          const box = el('div', 'mod-folder'); box.append(facts([[f.account, f.folder], ['Which folder', f.kindLabel]]));
          const files = el('ul', 'mod-paths');
          for (const p of f.paths) { const li = el('li'); li.append(el('span', 'mod-path', `${p.name} · ${p.path}`)); if (!p.folder) { const open = button('Open', { action: 'link', kind: 'openPath', path: p.path }); open.setAttribute('aria-label', `Open ${p.path}`); open.id = ('mod-open-' + v.id + '-' + p.path).replace(/[^a-zA-Z0-9_-]/g, '-'); li.append(open); } files.append(li); }
          box.append(files); what.append(box);
        }
        body.append(what);
        if (v.off.length) { const warn = el('div', 'mod-warnings'); warn.append(el('h3', 'mod-sub', 'When it is off')); for (const off of v.off) warn.append(line(off)); body.append(warn); }
        body.append(part('Source and pin', facts([['Source', 'Built into Overseer'], ['Version and fingerprint', v.fingerprint || 'Built-in']])));
      } });
  }
  function onLabel(bindings) { const on = bindings.filter(b => b.enabled); return on.length ? 'On: ' + on.map(b => scopeName(b.scope).replace(/ \(.*\)$/, '')).join(', ') : 'Off'; }
  /** What it does, in the list's own words (a skill bundle's are derived from its reviewed support). */
  function described(body, v) {
    body.append(part('What it does', line(v.summary || v.manifest?.summary || '', 'mod-lead')));
  }
  /** Its hooks, skills, and files and permissions. */
  function mechanics(body, v, { files = true } = {}) {
    const hooks = hookLines(v);
    if (hooks.length) body.append(part('Hooks', lines(hooks)));
    skillDetails(body, v);
    const perms = part('Files and permissions', lines(permissionLines(v)));
    if (files && (v.files || []).length) perms.append(details('Pinned files', filesList(v.files)));
    body.append(perms);
  }
  /** Where a mod comes from: its pinned repository and commit (AC-329), and an available update. */
  function sourcePart(v, update) {
    const p = v.pinned, short = c => String(c || '').slice(0, 12);
    const rows = p ? [['Source', `${v.sourceLabel} @ ${p.ref}`], ['Pinned commit', short(p.commit)], ['Version and fingerprint', v.pin]]
      : [['Source', v.source], ['Version and fingerprint', v.pin]];
    if (v.buildText) rows.push(['Build', v.buildText]);
    const node = part('Source and pin', facts(rows));
    if (update) {
      // A recipe names the source that moved (recipes RFC, R4): its repository or release, the old
      // and new pin, and how many of the files the mod uses changed.
      const from = update.from || {}, to = update.to || {}, files = (update.files || []).length;
      const where = update.source_name && update.source_name !== 'self' ? (from.github || to.github || update.source_name) : null;
      const text = where
        ? `Update available: ${where} ${from.tag || short(from.commit)} to ${to.tag || short(to.commit)}, ${files} file${files === 1 ? '' : 's'} changed. Preview it to see what changes; nothing changes until you accept.`
        : `Update available: ${update.ref} now names commit ${short(update.commit)} (installed: ${short(update.installed_commit)}). Preview it to see what changes; nothing changes until you accept.`;
      node.append(line(text, 'mod-state'));
      const actions = el('div', 'mod-actions'); actions.append(button('Preview update', update.move ? { action: 'preview', modId: update.mod_id, move: update.move, operation: 'update' } : { action: 'preview', source: update.source, operation: 'update' }, true)); node.append(actions);
    }
    return node;
  }
  function installedRow(v) {
    const bindings = state.data.bindings.filter(b => b.fingerprint === v.fingerprint);
    const allAgents = bindings.find(b => b.scope.kind === 'all_agents');
    return row(v.fingerprint, { name: v.name, summary: v.summary, kind: (v.kind || 'Mod'), origin: v.origin, applies: (v.applies || 'All harnesses'), stateText: onLabel(bindings), on: !!allAgents?.enabled, fingerprint: v.fingerprint, update: !!v.update,
      switchMessage: allAgents ? { revision: state.data.revision, bindingId: allAgents.id, fingerprint: v.fingerprint, action: 'bind', enabled: !allAgents.enabled } : { action: 'bind', revision: state.data.revision, fingerprint: v.fingerprint, scope: { kind: 'all_agents' }, enabled: true, filters: { harnesses: [], accounts: [], models: [] } },
      body: body => {
        described(body, v);
        body.append(scopes(v, bindings));
        for (const b of bindings) if (Object.values(b.filters || {}).some(x => x.length)) body.append(line(`${scopeName(b.scope)} filters: ${Object.entries(b.filters).map(([k, vs]) => `${k}: ${vs.length ? vs.join(', ') : 'any'}`).join('; ')}.`));
        mechanics(body, v);
        body.append(sourcePart(v, v.update));
        const actions = el('div', 'mod-actions');
        if (v.homepage) actions.append(button('Open source website', { action: 'link', url: v.homepage }));
        // Owner: Mods has toggles only, no Remove.
        if (actions.children.length) body.append(actions);
        if (state.preview && state.preview.version?.id === v.id) body.append(preview());
      } });
  }
  function availableRow(v) {
    const name = v.name || v.manifest.name, source = 'bundled:' + v.id;
    return row('available-' + v.id, { name, summary: v.summary || v.manifest.summary, kind: (v.kind || 'Mod'), origin: v.origin, applies: (v.applies || 'All harnesses'), stateText: 'Not installed', on: false,
      switchMessage: { action: 'installAndEnable', source },
      body: body => {
        described(body, v);
        body.append(line('Not installed. The switch shows its exact pinned files, asks you to confirm, installs it and turns it on for all agents.'));
        mechanics(body, v, { files: false });
        body.append(sourcePart(v));
        const actions = el('div', 'mod-actions'); actions.append(button('Preview ' + name, { action: 'preview', source, operation: 'install' }, true)); body.append(actions);
        if (state.preview && state.preview.version?.id === v.id) body.append(preview());
      } });
  }
  function list() {
    const area = el('div', 'mod-list'); area.id = 'mod-list'; area.setAttribute('role', 'list');
    const builtinsArea = el('div', 'mod-group'); builtinsArea.id = 'mod-builtins';
    for (const v of state.builtins || []) builtinsArea.append(builtinRow(v));
    const libraryArea = el('div', 'mod-group'); libraryArea.id = 'mod-library';
    for (const v of state.library) libraryArea.append(installedRow(v));
    const installed = new Set((state.data.installed || []).map(v => v.fingerprint));
    for (const v of (state.catalog || state.data.available_bundled || []).filter(v => !installed.has(v.fingerprint))) libraryArea.append(availableRow(v));
    for (const u of state.data.unavailable || []) libraryArea.append(row('unavailable-' + u.id, { name: u.id === 'less-tool-noise' ? 'Less tool noise' : u.id, summary: u.reason, kind: u.id === 'less-tool-noise' ? 'Tool-result transform' : 'Mod', applies: u.id === 'less-tool-noise' ? 'OpenCode' : 'Unavailable', stateText: 'Unavailable', on: false, unavailable: true, body: body => body.append(line(u.reason)) }));
    area.append(builtinsArea, libraryArea);
    if (!state.library.length && !(state.builtins || []).length) area.append(line('No mods installed.'));
    return area;
  }
  function comparisons() {
    const area=section('Compare Mods'); area.id='mod-compare';
    area.append(line('Run baseline, Trail, Less tool noise and both from one frozen commit and prompt. Each arm gets one isolated worktree and one attempt. Auto routing and Continuity cannot change the pinned route.'));
    const installed=state.data.installed || [], trail=installed.find(v=>v.id==='trail-code'), rtk=installed.find(v=>v.id==='less-tool-noise');
    const profiles=(state.profiles || []).filter(p=>p.harness==='opencode');
    if (!trail || !rtk) area.append(line('Install Trail Code and Less tool noise to create a comparison. Existing reports remain readable.','mod-state'));
    else if (!profiles.length) area.append(line('Add an OpenCode account before creating a Trail + Less tool noise comparison. Codex and Claude Code do not yet expose a qualified result-replacement adapter.','mod-state'));
    else {
      const form=el('form','mod-binding-form'); form.id='mod-compare-form';
      const repo=select((state.compareRepositories || []).map(value=>[value,value]));
      const profile=select(profiles.map(p=>[p.id,[p.name,p.account].filter(Boolean).join(' · ')]));
      const model=el('input'); model.placeholder='default';
      const limit=el('input'); limit.type='number'; limit.min='1024'; limit.value='64000';
      const prompt=el('textarea'); prompt.rows=5; prompt.placeholder='One frozen task used unchanged in every arm';
      const skillBundles=installed.filter(v=>(v.manifest?.skills || (v.skills||[]).length) && (state.data.support?.reviewed_skill_fingerprints || []).includes(v.fingerprint) && state.data.support?.native_skills?.opencode === 'reviewed_tstack_private_paths');
      const skills=select([['','No skills'],...skillBundles.map(v=>[v.fingerprint,v.manifest.name])]);
      const styles=installed.filter(v=>v.manifest?.style || Object.values(v.manifest?.hooks||{}).flat().some(s=>s.action==='add_text'&&s.slot==='style')); const style=select([['','No style'],...styles.map(v=>[v.fingerprint,v.manifest.name])]);
      form.append(field('Repository',repo),field('Account and harness',profile),field('Model',model),field('Context limit',limit),field('Optional style held constant',style),field('Optional skills held constant',skills),field('Frozen task',prompt));
      const start=button('Start four-arm comparison',()=>{ if(!repo.value||!profile.value||!prompt.value.trim()){prompt.focus();return null;} return {action:'compareCreate',repo:repo.value,profile_id:profile.value,model:model.value,context_limit:limit.value,style_fingerprint:style.value,skill_fingerprint:skills.value,prompt:prompt.value}; },true,true);
      start.addEventListener('click',event=>event.preventDefault());
      form.append(line('OpenCode uses its native effort and permission settings.'),start); form.addEventListener('submit',event=>event.preventDefault()); area.append(form);
    }
    for (const experiment of state.comparisons || []) {
      const card=el('div','mod-row'); card.dataset.experiment=experiment.id;
      card.append(el('h3',null,`Comparison · ${experiment.state}`),facts([['Created',new Date(experiment.created_ms).toLocaleString()],['Harness',ui.HARNESS[experiment.route?.harness] || 'Unknown'],['Harness version',experiment.route?.harness_version],['Model',experiment.route?.model || 'default'],['Effort',experiment.route?.effort || 'default'],['Commit',experiment.route?.commit],['Frozen configuration',experiment.config_fingerprint]]));
      if (experiment.selected?.skills) { const v=installed.find(v=>v.fingerprint === experiment.selected.skills); card.append(facts([['Skills held constant', `${v?.manifest?.name || 'Pinned native skills'} · ${experiment.selected.skills}`]])); }
      const arms=el('ul'); for(const arm of experiment.arms || []) { const item=el('li','mod-arm'); item.append(el('span',null,`${arm.label.replace('_',' + ')} · ${arm.state}${arm.invalid_reason?' · '+arm.invalid_reason:''}`)); if(arm.run_id) { const drill=el('span','mod-actions mod-arm-actions'); drill.append(button('Inspect evidence',{action:'inspect',runId:arm.run_id}),button('Open agent',{action:'openRun',runId:arm.run_id})); item.append(drill); } arms.append(item); } card.append(arms);
      const actions=el('div','mod-actions'); if(['planned','running'].includes(experiment.state)) actions.append(button('Refresh and continue',{action:'compareAdvance',experimentId:experiment.id},true),button('Cancel',{action:'compareCancel',experimentId:experiment.id},true)); card.append(actions);
      const report=experiment.report; if(report){ const rows=el('ul'); for(const row of report.paired_differences || []) rows.append(el('li',null,`${row.metric}: baseline ${row.baseline??'unknown'} · Trail Δ ${row.trail_difference??'unknown'} · RTK Δ ${row.rtk_difference??'unknown'} · interaction ${row.interaction??'unknown'}`)); card.append(details(`Local report · ${report.sample_size || 0} completed arms`,rows),line(report.notice)); }
      area.append(card);
    }
    if(!(state.comparisons || []).length) area.append(line('No comparisons yet.'));
    return area;
  }
  // Compare skills: drag a skill in, then add versions of it. Agents always get the skill under its
  // one name; Overseer serves the next version on each use and saves each set of uses.
  const SG = window.OverseerSkillGroups;
  let dragging = null;
  function skillGroups() {
    const area = section('Compare skills'); area.id = 'skill-groups';
    area.append(line('Drag a skill into the group, then add versions of it as .md files. Agents always get the skill under its one name. Each time an agent uses it, Overseer records the use and serves the next version. Every set of uses, one per version, is saved in its own folder.'));
    const tool = select(SG.TOOLS, state.skillTool || 'claude'); tool.id = 'skill-group-tool'; tool.setAttribute('aria-label', 'Tool');
    tool.addEventListener('change', () => post({ action: 'skillTool', harness: tool.value }));
    area.append(field('Tool', tool));
    const pool = SG.skills(state.skillPieces || []), group = state.skillGroup;
    const columns = el('div', 'skg-columns');
    // The skills to drag (or click) in.
    const palette = el('div', 'skg-palette'); palette.id = 'skill-group-palette'; palette.setAttribute('role', 'list'); palette.setAttribute('aria-label', 'Skills');
    for (const c of pool) {
      const chip = el('button', 'skg-chip' + (group?.skill === c.name ? ' skg-used' : '')); chip.type = 'button'; chip.draggable = c.versions;
      chip.dataset.name = c.name; chip.setAttribute('role', 'listitem'); chip.disabled = !c.versions;
      chip.title = c.versions ? 'Drag into the group, or click to choose it.' : 'Overseer cannot serve versions of this skill.';
      chip.setAttribute('aria-label', c.versions ? `Compare versions of ${c.label}` : `${c.label}: no versions`);
      chip.append(ui.icon('gripper', 'skg-grip'), el('span', 'skg-chip-name', c.label));
      if (!c.versions) chip.append(el('span', 'skg-chip-count', 'no versions'));
      chip.addEventListener('click', () => post({ action: 'skillGroupOpen', skill: c.name }));
      chip.addEventListener('dragstart', e => { dragging = c.name; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', c.name); });
      chip.addEventListener('dragend', () => { dragging = null; });
      palette.append(chip);
    }
    if (!pool.length) palette.append(line('No skills for this tool. Turn on a mod with skills, or add a skill to the tool.'));
    // The group: the chosen skill and its versions in serving order.
    const drop = el('ol', 'skg-sequence'); drop.id = 'skill-group-versions'; drop.setAttribute('aria-label', 'Versions of the skill');
    drop.addEventListener('dragover', e => { if (!dragging) return; e.preventDefault(); drop.classList.add('skg-over'); });
    drop.addEventListener('dragleave', e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('skg-over'); });
    drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('skg-over'); const name = dragging || e.dataTransfer.getData('text/plain'); dragging = null; if (pool.some(c => c.name === name)) post({ action: 'skillGroupOpen', skill: name }); });
    for (const row of SG.rows(group)) {
      const item = el('li', 'skg-item' + (row.next ? ' skg-next' : '')); item.dataset.version = row.id;
      item.append(el('span', 'skg-letter', String(row.number)), el('span', 'skg-item-name', row.label), el('span', 'skg-item-skills', row.next ? 'served next' : ''));
      if (!row.own) {
        const b = el('button', 'skg-icon'); b.type = 'button'; b.title = 'Remove'; b.setAttribute('aria-label', `Remove ${row.label}`); b.dataset.mutates = 'true';
        b.disabled = busy || !state.trusted || !state.connected; b.append(ui.icon('close'));
        b.addEventListener('click', () => post({ action: 'skillVersionRemove', skill: group.skill, ids: [row.id] }));
        item.append(b);
      }
      drop.append(item);
    }
    if (!group) drop.append(el('li', 'skg-empty', 'Drop a skill here'));
    const left = el('div', 'skg-column'), right = el('div', 'skg-column');
    left.append(el('h3', 'mod-sub', 'Skills'), palette);
    right.append(el('h3', 'mod-sub', group ? group.skill : 'Group'), drop);
    if (group) {
      right.append(line(SG.next(group), 'mod-state skg-progress'));
      const actions = el('div', 'mod-actions');
      const add = button('Add versions…', { action: 'skillVersionAdd', skill: group.skill }, true, true); add.id = 'skill-group-add';
      actions.append(add);
      if (group.count > 1) actions.append(button('Remove all versions', { action: 'skillVersionRemove', skill: group.skill, ids: SG.rows(group).filter(r => !r.own).map(r => r.id) }, true));
      actions.append(button('Open results folder', { action: 'link', kind: 'openEvals', skill: group.skill }));
      right.append(actions);
    }
    columns.append(left, right); area.append(columns);
    if (state.skillNote) area.append(line(state.skillNote, 'mod-note'));
    if (group) {
      area.append(line(`Results: ${group.results}/<set>/`, 'mod-note skg-folder'));
      const sets = el('ol', 'skg-runs'); sets.id = 'skill-group-sets';
      for (const set of group.sets || []) { const li = el('li', 'skg-run'); li.dataset.set = set.name; li.dataset.state = set.complete ? 'completed' : 'running'; li.append(el('span', 'skg-run-text', SG.setLine(set))); sets.append(li); }
      if (!(group.sets || []).length) area.append(line('No uses yet. Sets appear here as agents use the skill.'));
      else area.append(el('h3', 'mod-sub', 'Sets'), sets);
    }
    return area;
  }
  const scopeName = s => ({ all_agents: 'All agents (excludes Overseer and watchers)', watchers: 'Watchers', overseer: 'Overseer' })[s.kind] || (s.kind === 'repository' ? 'Repository: ' + s.repo_key : 'One agent: ' + s.run_id);
  function preview() {
    const p = state.preview, area = section('Review preview'); area.id = 'mod-preview';
    area.append(line(`${p.version.manifest.name} · ${p.operation} · version ${p.version.version}`, 'mod-state'), facts([['Fingerprint', p.fingerprint], ['Source', p.pin ? `${p.pin.repo}${p.pin.path ? '/' + p.pin.path : ''} @ ${p.pin.ref}` : p.version.source], ...(p.pin ? [['Pinned commit', `${p.pin.commit} (${p.pin.ref})`]] : []), ['Permissions', p.permissions?.length ? p.permissions.map(permissionWords).join(' ') : 'No executable permissions requested']]));
    if (p.diff && !p.diff.unchanged) { const box = el('div', 'mod-diff'); box.id = 'mod-update-diff'; for (const f of p.diff.files || []) { box.append(line(`${f.change}: ${f.path}`, 'mod-state')); if (f.diff) box.append(el('pre', 'mod-diff-lines', f.diff)); } area.append(details('What this update changes', box)); }
    const previous = p.previous || []; area.append(line(previous.length ? `Previously installed fingerprints: ${previous.map(v => v.fingerprint).join(', ')}. Existing bindings remain pinned.` : 'This mod has no installed version.'));
    for (const [path, content] of Object.entries(p.contents || {})) {
      const old = previous.flatMap(v => v.files || []).find(f => f.path === path), current = p.files?.find(f => f.path === path);
      const label = `${path} · ${current?.bytes ?? 'unknown'} bytes · ${old ? old.sha256 === current?.sha256 ? 'unchanged' : 'changed' : 'new file'}`;
      const pre = el('pre', 'mod-code', content); area.append(details(label, pre));
    }
    for (const file of p.files || []) if (!Object.hasOwn(p.contents || {}, file.path)) {
      const old = previous.flatMap(v => v.files || []).find(f => f.path === file.path);
      area.append(line(`${file.path} · ${file.bytes} bytes · SHA-256 ${file.sha256} · ${old ? old.sha256 === file.sha256 ? 'unchanged' : 'changed' : 'new binary file'}`));
    }
    for (const old of previous.flatMap(v => v.files || [])) if (!p.files?.some(f => f.path === old.path)) area.append(line('Removed file: ' + old.path));
    area.append(line(p.notice || 'Installation never enables this mod.'), button(p.operation === 'update' ? 'Update after confirmation…' : 'Install after confirmation…', { action: 'install', previewId: p.id }, true, true)); return area;
  }
  function applied() {
    const a = state.applied, area = section('Applied to a turn'); area.id = 'mod-applied'; area.append(field('Inspect agent or Overseer session', select([['', 'Choose a run'], ...(state.runs || []).map(r => [r.id, r.title])], state.runId)));
    area.querySelector('select').id = 'mod-inspect-run';
    area.querySelector('select').addEventListener('change', e => post({ action: 'inspect', runId: e.target.value }));
    area.append(line(a.state, 'mod-state'), facts([...(a.userSettings ? [['Harness settings', a.userSettings.text + (a.userSettings.reason ? ` · ${a.userSettings.reason}` : '')]] : []), ['Desired for the next turn', a.desired], ['Execution order', (a.executionOrder || []).join(' → ') || 'No Mod slots selected'], ['Last recorded turn', a.last], ['Children', a.coverage]]));
    for (const d of a.decisions) area.append(line(d));
    if (a.measurement?.raw_results) {
      const m = a.measurement, reduction = m.estimated_reduction_percent == null ? 'Unknown' : `${m.estimated_reduction_percent}% (${m.estimated_reduction_bytes} bytes)`;
      const usage = m.reported_usage || {}, known = value => value == null ? 'Unknown' : String(value);
      const tokens = usage.samples ? `${known(usage.input_tokens)} input · ${known(usage.output_tokens)} output · ${known(usage.reasoning_output_tokens)} reasoning` : 'Unknown';
      area.append(facts([['Tool results observed', m.raw_results], ['Results transformed', m.transformed_results], ['Results left unchanged', m.bypassed_results], ['Transformed payload bytes', `${m.raw_bytes_for_transformed_results} before · ${m.replacement_bytes} after`], ['Estimated payload reduction', reduction], ['Harness-reported tokens', tokens], ['Harness-reported cache tokens', known(m.reported_cache_usage)], ['Harness-reported cost', m.reported_cost == null ? 'Unknown' : String(m.reported_cost)], ['Retrieval marker overhead', m.retrieval_overhead_bytes == null ? 'Unknown' : `${m.retrieval_overhead_bytes} bytes`] ]));
      area.append(line(m.notice));
    }
    if (a.snapshot) {
      const s = a.snapshot; area.append(facts([['Turn', s.turn_id], ['Plan fingerprint', a.planFingerprint || 'Unavailable'], ['Applied fingerprints', (s.applied_fingerprints || []).join(', ') || 'None recorded'], ['Planned fingerprints', (s.planned_fingerprints || []).join(', ') || 'None'], ['Transport', ui.HARNESS[s.transport] || 'Unknown transport'], ['Original text digest', s.digest]]));
      if (a.context) {
        const c = a.context, sources = c.sources || [];
        area.append(facts([['Trail status', c.status], ['Pinned indexed revision', c.indexed_revision], ['Exact query', c.query], ['Freshness', c.freshness], ['Returned bytes', c.returned_bytes], ['Prompt bytes added', c.added_bytes], ['Estimated prompt tokens', c.estimated_tokens], ['Bypass or unsupported reason', c.bypass || 'None']]));
        if (sources.length) { const list = el('ul'); for (const source of sources) list.append(el('li', null, `${source.title || source.kind || 'Source'} · ${source.pointer || 'Unknown location'}`)); area.append(details('Trail file and symbol sources', list)); }
      }
      if (s.text) area.append(details('Recorded mod text' + (s.text_redacted ? ' (credentials redacted)' : ''), el('pre', 'mod-code', s.text)));
    }
    if (a.inheritedPlanFingerprint) area.append(facts([['Inherited plan fingerprint', a.inheritedPlanFingerprint]]));
    area.append(line(a.notice || 'Text guidance does not enforce prose or change permissions. Disabling does not erase instructions already in session history.')); return area;
  }
  function menu() {
    const m = el('details', 'mod-menu'); m.id = 'mod-menu';
    const sum = el('summary', 'mod-menu-button'); sum.setAttribute('aria-label', 'More Mods actions'); sum.title = 'Install from a folder, compare, applied turns and recent changes';
    sum.append(ui.icon ? ui.icon('ellipsis') : el('span', null, '…')); m.append(sum);
    const items = el('div', 'mod-menu-items'); items.setAttribute('role', 'menu');
    const item = (label, message, mutate) => { const b = button(label, message, mutate); b.classList.add('mod-menu-item'); b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { m.open = false; }); items.append(b); };
    const show = key => () => { if (extras.has(key)) extras.delete(key); else extras.add(key); draw(); return null; };
    item('Install from GitHub…', { action: 'github' }, true);
    item('Install from folder…', { action: 'local', operation: 'install' }, true);
    item('Update from folder…', { action: 'local', operation: 'update' }, true);
    item(extras.has('compare') ? 'Hide comparisons' : 'Compare Mods', show('compare'));
    item(extras.has('skills') ? 'Hide skill comparisons' : 'Compare skills', show('skills'));
    item(extras.has('applied') || state.runId ? 'Hide applied turns' : 'Applied to a turn', () => { if (extras.has('applied') || state.runId) { extras.delete('applied'); if (state.runId) post({ action: 'inspect', runId: '' }); else draw(); } else { extras.add('applied'); draw(); } return null; });
    item(extras.has('story') ? 'Hide recent changes' : 'Recent changes', show('story'));
    item('Refresh', { action: 'refresh' });
    m.append(items); return m;
  }
  function story() {
    const area = section('Recent mod changes'); area.id = 'mod-story'; area.append(line('Shows the latest retained or observed Mods events; older changes may not be in this page.'));
    for (const ev of state.story || []) {
      const p = ev.payload || {}, target = (state.runs || []).find(r => r.id === ev.run_id);
      const outcome = { transport_accepted: 'Turn accepted by transport', prepared: 'Prepared; delivery not confirmed', failed_before_effect: 'Launch failed before delivery', uncertain_after_effect: 'Delivery outcome uncertain' }[p.snapshot?.outcome] || 'Delivery outcome unknown';
      const change = { install: 'Installed', update: 'Updated', remove: 'Removed', bind: 'Scope changed', unbind: 'Scope override removed' }[p.operation] || 'Changed';
      area.append(line([ev.ts_ms ? new Date(ev.ts_ms).toLocaleString() : '', ev.kind === 'mods_applied' ? outcome : change,
        ev.kind === 'mods_applied' ? target?.title || 'An agent' : p.mod_id || ''].filter(Boolean).join(' · ')));
    }
    if (!state.story?.length) area.append(line('No recent mod changes in the retained page.'));
    return area;
  }
  function draw() {
    const focused = document.activeElement, oldId = focused?.id;
    const drafts = new Map([...root.querySelectorAll('form')].map(f => [f.dataset.fingerprint, [...f.querySelectorAll('input,select')].map(i => [i.value, i.checked])])); const opened = [...root.querySelectorAll('details[open]')].map(d => d.querySelector('summary')?.textContent);
    root.replaceChildren(); root.setAttribute('aria-busy', 'false'); root.dataset.revision = state.data ? String(state.data.revision) : '';
    const top = el('header', 'mod-top'), titles = el('div', 'mod-titles');
    titles.append(el('h1', null, 'Mods'));
    if (state.connected && state.data) {
      const installed = new Set((state.data.installed || []).map(v => v.fingerprint));
      const count = (state.builtins || []).length + (state.library || []).length + (state.catalog || state.data.available_bundled || []).filter(v => !installed.has(v.fingerprint)).length;
      const on = (state.builtins || []).filter(v => v.scopes.some(b => b.enabled)).length + (state.library || []).filter(v => (state.data.bindings || []).some(b => b.fingerprint === v.fingerprint && b.enabled)).length;
      titles.append(el('p', 'mod-subtitle', `${count} mods · ${on} on · a change reaches agents from their next turn`));
    }
    top.append(titles, el('span', 'mod-spacer'));
    if (state.connected && state.data) top.append(menu()); else top.append(button('Refresh', { action: 'refresh' }));
    root.append(top);
    if (state.error) { const e = line(state.error, 'mod-error'); e.setAttribute('role', 'alert'); root.append(e); }
    if (!state.connected || !state.data) { root.append(line('Current library unavailable. Reconnect and refresh before making changes.')); return; }
    if (!state.trusted) { const n = line('Restricted workspace: Mods are read-only. Trust this workspace to preview, install or change bindings.'); n.setAttribute('role', 'status'); root.append(n); }
    // A preview opens inside its mod's row; a folder preview of a new mod shows above the list.
    let previewInRow = false;
    if (state.preview) {
      const id = state.preview.version?.id, inst = (state.library || []).find(v => v.id === id), installed = new Set((state.data.installed || []).map(v => v.fingerprint));
      const avail = (state.catalog || state.data.available_bundled || []).find(v => v.id === id && !installed.has(v.fingerprint));
      if (inst) { expanded.add(inst.fingerprint); previewInRow = true; } else if (avail) { expanded.add('available-' + id); previewInRow = true; }
    }
    if (state.preview && !previewInRow) root.append(preview());
    root.append(list(), line(state.qualification, 'mod-note mod-footnote'));
    if (extras.has('applied') || state.runId) root.append(applied());
    if (extras.has('compare')) root.append(comparisons());
    if (extras.has('skills')) root.append(skillGroups());
    if (extras.has('story')) root.append(story());
    for (const d of root.querySelectorAll('details')) if (opened.includes(d.querySelector('summary')?.textContent) && d.id !== 'mod-menu') d.open = true;
    for (const form of root.querySelectorAll('form')) { const draft = drafts.get(form.dataset.fingerprint); [...form.querySelectorAll('input,select')].forEach((i, n) => { if (draft?.[n]) { i.value = draft[n][0]; if (i.type === 'checkbox') i.checked = draft[n][1]; } i.id = `mod-form-${form.dataset.fingerprint}-${n}`; }); form.querySelector('select')?.dispatchEvent(new Event('change')); }
    [...root.querySelectorAll('button,summary,select')].forEach((n, i) => { if (!n.id) n.id = `mod-control-${i}`; });
    if (oldId) document.getElementById(oldId)?.focus();
  }
  window.addEventListener('message', e => { if (e.data.type !== 'mods') return; state = e.data; busy = false; draw(); });
  vscode.postMessage({ action: 'ready' });
})();
