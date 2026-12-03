// Words derived from daemon records. A desired plan is never proof of delivery.
function qualification(data = {}) {
  const unavailable = (data.unavailable || []).find(item => item.id === 'less-tool-noise');
  const trail = 'Trail Code can add bounded source-attributed context from a fresh exact private snapshot on qualified agent transports.';
  if (unavailable) return `${trail} Less tool noise is unavailable on this computer${unavailable.reason ? `: ${unavailable.reason}` : ''}. Other result types remain unavailable.`;
  return `${trail} OpenCode can also apply the pinned Less tool noise transformer to supported successful cargo test results. Other result types remain unavailable. Exact originals stay recoverable; payload reduction is separate from model usage and cost.`;
}
/** A recipe's build in words: what installed it, how much, and how long it took (R7). */
function buildText(b) {
  if (!b || !Number.isFinite(b.duration_ms)) return null;
  const s = b.duration_ms / 1000;
  const took = s < 60 ? `${s < 10 ? s.toFixed(1) : Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  return `Built in ${took} · ${b.downloads} packages${b.pnpm ? ` · Overseer's pnpm ${b.pnpm}` : ''}`;
}
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function safeUrl(value) { try { const u = new URL(String(value)); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : null; } catch { return null; } }
function scope(s = {}) { return ({ all_agents: 'All agents (excludes Overseer and watchers)', watchers: 'Watchers', overseer: 'Overseer' })[s.kind] || (s.kind === 'repository' ? `Repository: ${s.repo_key}` : s.kind === 'agent' ? `One agent: ${s.run_id}` : 'Unknown scope'); }
function library(data) {
  const labels = { claude: ['reviewed_tstack_session_plugin', 'Claude Code'], opencode: ['reviewed_tstack_private_paths', 'OpenCode'], 'codex-app': ['reviewed_tstack_process_roots', 'Codex'] };
  return (data?.installed || []).map(v => {
    // Schema 1 lists its skills in the manifest; a recipe's come from its source (the daemon names them).
    const entries = v.manifest?.skills?.entries || (v.skills || []).map(name => ({ name }));
    const reviewed = (data?.support?.reviewed_skill_fingerprints || []).includes(v.fingerprint);
    const routes = reviewed ? Object.entries(labels).filter(([key, [qualified]]) => data?.support?.native_skills?.[key] === qualified).map(([, [, label]]) => label) : [];
    const skillSupport = !entries.length ? undefined : !routes.length ? 'Native discovery is not qualified for this pinned bundle on the reported harnesses.' : `Supported native discovery: ${routes.join(', ')}. Direct native children, local models and Codex CLI exec are unsupported. Helpers use normal permissions. Council and Sol reviews need an agent started with Auto in Codex or OpenCode and available, allowed models. Missing reviewers stay unavailable. Disabling affects future turns and cannot erase session history.`;
    // AC-329: the ref this GitHub mod follows names a newer commit; previewed and applied only on accept.
    const update = (data?.updates || []).find(u => u.mod_id === v.id && u.fingerprint === v.fingerprint);
    const pinned = pinOf(v, data);
    return { ...v, update, pinned, sourceLabel: pinned ? `${pinned.repo}${pinned.path ? '/' + pinned.path : ''}` : v.source, kind: kind(v), applies: applies(v, data), origin: origin({ ...v, pin: pinned }), name: v.manifest?.name || v.id, summary: routes.length ? `${entries.length} on-demand skills with scope-controlled native discovery` : v.manifest?.summary || '', skillNames: entries.map(e => e.name), skillSupport, pin: `Version ${v.version} · ${v.fingerprint}`, buildText: buildText(v.build), homepage: safeUrl(v.manifest?.homepage), state: (data.bindings || []).some(b => b.fingerprint === v.fingerprint && b.enabled) ? 'Installed; enabled bindings exist' : 'Installed; no enabled bindings' };
  });
}
// The built-in mods for your own harness settings (mods RFC).
const BUILTIN_NAMES = { 'claude-settings': 'Claude Code settings', 'codex-settings': 'Codex settings', 'opencode-settings': 'OpenCode settings' };
const TRANSPORTS = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'OpenCode server' };
/** names: { profile(id), run(id) } give the owner-facing account and agent names. */
function builtins(data, names = {}) {
  const label = s => s?.kind === 'agent' ? `One agent: ${names.run?.(s.run_id) || 'an agent'}` : scope(s);
  return (data?.builtin || []).map(v => {
    const b = v.builtin || {}, bindings = v.bindings || [];
    const scopes = bindings.map(x => ({ id: x.id, scope: x.scope, label: label(x.scope), enabled: !!x.enabled, locked: !!x.locked,
      isDefault: x.actor === 'default', defaultRow: String(x.id).startsWith('builtin-') }));
    const on = scopes.filter(x => x.enabled).map(x => x.label.replace(/ \(.*\)$/, '')), off = scopes.filter(x => !x.enabled).map(x => x.label.replace(/ \(.*\)$/, ''));
    const state = [on.length ? `On: ${on.join(', ')}` : '', off.length ? `Off: ${off.join(', ')}` : ''].filter(Boolean).join(' · ') || 'No bindings: each harness loads its own settings as in the plain CLI';
    return { ...v, builtinMod: true, kind: 'Harness settings', applies: b.label || '', name: v.manifest?.name || BUILTIN_NAMES[v.id] || v.id, summary: v.manifest?.summary || '', harness: b.label || '', state, scopes,
      folders: (b.folders || []).map(f => ({ account: (f.profile_id && names.profile?.(f.profile_id)) || (f.kind === 'desktop' ? 'Desktop login' : 'Account signed in by Overseer'), kind: f.kind,
        kindLabel: f.kind === 'overseer' ? 'Signed in by Overseer: its own folder' : 'Desktop-linked: the desktop app\'s own folder', folder: f.folder, paths: f.paths || [] })),
      off: (b.off || []).map(o => `Off on ${TRANSPORTS[o.harness] || o.harness}: ${o.applied ? `${o.launch}. ${o.note}` : o.note}`),
      promise: 'Built in. Reads the harness\'s existing files where they are; Overseer never copies, changes or writes them.' };
  });
}
function userSettings(row, folder) {
  if (!row) return undefined;
  const name = row.name || BUILTIN_NAMES[row.mod_id] || row.mod_id;
  const where = folder?.folder ? ` · ${folder.folder}` : '';
  return { name, on: !!row.enabled, applied: row.applied !== false,
    text: row.enabled ? `${name} · On${where}` : `${name} · Off${row.applied === false ? ' (not applied on this transport)' : ''}`, reason: row.reason || '' };
}
function decision(d = {}) {
  const status = ({ selected: 'Selected', context_bypassed: 'Bypassed this turn', unqualified: 'Unavailable', unsupported_context: 'Unavailable', unsupported_program: 'Unavailable', unsupported_skills: 'Unavailable', disabled: 'Off', conflict: 'Conflict', not_for_harness: 'Another harness' })[d.status] || 'Not selected';
  const delivery = ({ native_skills: 'on-demand skills', per_turn_context: 'fresh context before the turn', native_result_transform: 'tool results before the model', native_system_prompt: 'native system prompt', native_developer_instructions: 'developer instructions', message_text: 'turn instructions', bypassed: 'no context this turn', user_settings: 'harness settings, read in place', user_settings_excluded: 'harness settings left out', unsupported: 'unavailable' })[d.delivery] || 'no delivery';
  const activation = ({ next_turn: 'next turn', next_thread: 'next agent session', immediate: 'now' })[d.activation] || 'unknown timing';
  return `${BUILTIN_NAMES[d.mod_id] || d.mod_id}: ${status} · ${d.reason} · ${delivery} · ${activation} · children ${d.children || 'unknown'}`;
}
/** The agent head's one line: every mod that reaches this agent next turn, your settings included. */
function headSummary(data) {
  if (!data) return undefined;
  const desired = data.desired || {};
  const names = (desired.versions || []).map(v => v.manifest?.name || v.id || v.mod_id).filter(Boolean);
  const settings = userSettings(desired.user_settings, data.user_settings_folder);
  const items = [...(settings ? [{ name: settings.name, on: settings.on, applied: settings.applied }] : []), ...names.map(name => ({ name, on: true, applied: true }))];
  if (!items.length) return undefined;
  const over = data.text_over_limit, kb = n => `${Math.ceil(n / 1024)} KB`;
  const label = [...(over ? ['Mod rules not sent: too long'] : []), ...items.map(i => i.on ? i.name : `${i.name} off`)].join(' · ');
  const title = [...(over ? [`Your mods' rules and style add up to ${kb(over.bytes)}. This agent takes up to ${kb(over.limit)}, so it gets none of them. Turn a mod off to fit.`] : []), 'Mods for the next turn', ...items.map(i => `${i.name}: ${i.on ? 'on' : i.applied ? 'off' : 'off, not applied on this transport'}`), settings?.reason, data.pending ? 'Pending: changes from the next turn' : ''].filter(Boolean).join('\n');
  return { label, title, items, warning: !!over, pending: !!data.pending };
}
function applied(data) {
  if (!data) return { state: 'Choose an agent to inspect its turns', desired: 'Not inspected', last: 'No recorded delivery', decisions: [], coverage: 'Child coverage: unknown' };
  const desired = data.desired || {}, last = data.last_turn;
  const names = (desired.versions || []).map(v => v.manifest?.name || v.id || v.mod_id).filter(Boolean);
  const settings = userSettings(desired.user_settings, data.user_settings_folder);
  return { userSettings: settings, state: data.pending ? `Pending next ${(desired.decisions || []).some(d => d.activation === 'next_thread' && d.status === 'selected') ? 'thread' : (desired.decisions || []).some(d => d.activation === 'next_thread') ? 'thread' : 'turn'}` : !last ? 'No recorded turn delivery' : 'Desired and last recorded state match',
    desired: [...(settings?.on ? [settings.name] : []), ...names].join(', ') || 'No mod text selected',
    last: !last ? 'No recorded delivery' : last.outcome === 'transport_accepted' ? (last.delivery === 'per_turn_context' || String(last.delivery).startsWith('per_turn_context_and_') ? `Fresh Trail context accepted · ${last.context_delivery?.added_bytes || last.added_bytes || 0} added bytes` : last.delivery === 'context_bypassed' ? `Trail context bypassed safely · ${last.context_delivery?.bypass || 'reason unavailable'}` : last.delivery === 'native_system_prompt' ? `Native system prompt accepted · ${last.added_bytes || 0} added bytes` : last.delivery === 'native_developer_instructions' ? `Developer instructions accepted · ${last.added_bytes || 0} added bytes` : last.delivery === 'message_text' ? `Message text accepted by transport · ${last.added_bytes || 0} added bytes` : last.delivery === 'native_result_transform' ? 'Tool-result transformation accepted' : String(last.delivery).startsWith('native_skills') ? 'Native skills passed to harness · on demand' : last.delivery === 'unsupported' ? 'Selected Mods unavailable on this route' : 'Transport accepted; delivery method unknown') : ({ prepared: 'Prepared; transport acceptance not recorded', failed_before_effect: 'Launch failed before effects', uncertain_after_effect: 'Launch outcome uncertain after effects' }[last.outcome] || 'Delivery outcome unknown'),
    decisions: (desired.decisions || []).map(decision), coverage: data.inheritance ? (data.inheritance.state === 'parent_turn_accepted' ? `Inherited parent turn ${data.inheritance.parent_turn_id} · ${(data.inheritance.applied_fingerprints || []).length ? data.inheritance.applied_fingerprints.join(', ') : 'no Mod text'}` : 'Parent context was not confirmed before this child') : 'Not a native child',
    executionOrder: desired.execution_order || [],
    planFingerprint: last?.plan_fingerprint,
    inheritedPlanFingerprint: data.inheritance?.plan_fingerprint,
    notice: data.notice || '', snapshot: last, context: last?.context_delivery, measurement: data.result_measurement };
}
/** Where a mod comes from, with its version: one tag in the list. */
/**
 * The pinned GitHub source of a mod (AC-329): its own pin, or, for an install from before AC-329
 * (source bundled:<id>, no pin), the catalog's pin when the files are the same.
 */
function pinOf(v = {}, data = {}) {
  if (v.pin && typeof v.pin === 'object') return v.pin;
  if (String(v.source || '').startsWith('bundled:')) {
    const entry = (data.available_bundled || []).find(e => e.id === v.id && e.fingerprint === v.fingerprint);
    if (entry?.pin && typeof entry.pin === 'object') return entry.pin;
  }
  return undefined;
}
function origin(v = {}) {
  const src = String(v.source || '');
  // Overseer's own mods come from their pinned GitHub repositories (AC-329), like any GitHub mod.
  const where = v.pin || /^github\.com\//.test(src) ? 'GitHub' : src.startsWith('bundled:') ? 'Overseer' : src.startsWith('builtin:') ? 'Built-in' : src.startsWith('/') ? 'Folder' : 'Mod';
  return v.version ? `${where} · v${v.version}` : where;
}
/** Every step of a Mods v2 hook mod, flattened. */
function hookSteps(m = {}) { return Object.values(m.hooks || {}).flatMap(steps => Array.isArray(steps) ? steps : []); }
/** A Mods v2 recipe's kind, read from what its steps do. */
function recipeKind(m = {}) {
  const steps = hookSteps(m);
  const args = steps.flatMap(s => s.action === 'add_args' ? (s.args || []) : []);
  if (args.includes('--mcp-config')) return 'MCP server';
  if (args.includes('--settings')) return 'Claude Code hooks';
  if (args.includes('--plugin-dir') || steps.some(s => s.action === 'add_skills')) return 'Skills';
  if (steps.some(s => s.action === 'add_text' && s.slot === 'style')) return 'Style';
  if (steps.some(s => s.action === 'run' && s.output === 'result')) return 'Tool-result transform';
  if (steps.some(s => s.action === 'run')) return 'Program';
  if (steps.length && steps.every(s => s.action === 'add_text')) return 'Rules';
  return 'Hooks';
}
/** Whether a version is a prose style (schema 1 [style] or a style recipe). */
function isStyle(v = {}) { const m = v.manifest || {}; return !!m.style || hookSteps(m).some(s => s.action === 'add_text' && s.slot === 'style'); }
/** The list row's type adornment: what kind of mod this is. */
function kind(v = {}) {
  if (v.builtin || v.builtinMod) return 'Harness settings';
  const m = v.manifest || {};
  if (m.schema_version >= 2 && m.hooks) return recipeKind(m);
  if (m.skills) return 'Skills';
  if (m.program || m.programs) return 'Tool-result transform';
  if (m.context) return 'Context';
  if (m.hooks) return 'Hooks';
  if (m.tools) return 'Tools';
  if (m.style) return 'Style';
  if (m.rules) return 'Rules';
  return 'Mod';
}
/** The list row's "applies to" adornment: the harnesses this mod reaches. */
function applies(v = {}, data = {}) {
  if (v.builtin || v.builtinMod) return v.builtin?.label || v.harness || 'One harness';
  const m = v.manifest || {};
  if (m.skills || hookSteps(m).some(s => s.action === 'add_skills')) {
    const labels = { claude: ['reviewed_tstack_session_plugin', 'Claude Code'], opencode: ['reviewed_tstack_private_paths', 'OpenCode'], 'codex-app': ['reviewed_tstack_process_roots', 'Codex'] };
    const reviewed = (data.support?.reviewed_skill_fingerprints || []).includes(v.fingerprint);
    const routes = reviewed ? Object.entries(labels).filter(([key, [q]]) => data.support?.native_skills?.[key] === q).map(([, [, l]]) => l) : [];
    return routes.length ? routes.join(', ') : 'Not qualified yet';
  }
  if (m.program || m.programs) return 'OpenCode';
  if (m.schema_version >= 2 && m.hooks) {
    // A recipe reaches the harnesses its steps name; steps with no harness reach every one.
    const names = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'OpenCode', generic: 'Programs' };
    const steps = hookSteps(m);
    if (!steps.length || steps.some(s => !(s.harness || []).length)) return 'All harnesses';
    return [...new Set(steps.flatMap(s => s.harness).map(h => names[h] || h))].join(', ');
  }
  return 'All harnesses';
}
module.exports = { buildText, kind, applies, isStyle, recipeKind, origin, qualification, escape, safeUrl, scope, library, applied, builtins, headSummary, BUILTIN_NAMES };
