const assert = require('assert');
const text = require('../../extension/src/mods-text');
const desired = { versions: [{ manifest: { name: 'tstack' } }], decisions: [{ mod_id: 'tstack', status: 'selected', delivery: 'native_skills', reason: 'Reviewed plugin', activation: 'next_turn' }] };
for (const delivery of ['native_skills', 'native_skills_and_text', 'native_skills_and_context', 'native_skills_and_context_and_native_result_transform']) {
  const display = text.applied({ desired, last_turn: { outcome: 'transport_accepted', delivery } });
  assert.match(display.last, /Native skills passed to harness/);
  assert.match(display.decisions[0], /on-demand skills/);
  assert.ok(!display.last.includes('unknown'));
}
const unavailable = text.applied({ desired: { decisions: [{ mod_id: 'tstack', status: 'unsupported_skills', delivery: 'unsupported', reason: 'Native adapter unavailable' }] }, last_turn: { outcome: 'transport_accepted', delivery: 'unsupported' } });
assert.match(unavailable.decisions[0], /Unavailable/);
assert.match(unavailable.last, /Selected Mods unavailable/);
console.log('PASS native skill delivery and unsupported routes have honest readable status');

const skillVersion = { id: 'tstack', fingerprint: 'reviewed-pin', manifest: { name: 'tstack', summary: 'Old pending summary', skills: { entries: [{ name: 'council' }, { name: 'sol-loop' }] } } };
const skillsData = { installed: [skillVersion], support: { reviewed_skill_fingerprints: ['reviewed-pin'], native_skills: { claude: 'reviewed_tstack_session_plugin', opencode: 'reviewed_tstack_private_paths', 'codex-app': 'reviewed_tstack_process_roots', codex: 'unsupported_cli_exec_discovery' } } };
const qualifiedSkills = text.library(skillsData)[0];
assert.match(qualifiedSkills.skillSupport, /Codex/);
assert.match(qualifiedSkills.skillSupport, /Claude Code/);
assert.match(qualifiedSkills.skillSupport, /OpenCode/);
assert.match(qualifiedSkills.skillSupport, /CLI exec.*unsupported/);
assert.match(qualifiedSkills.skillSupport, /local models.*unsupported/);
assert.match(qualifiedSkills.skillSupport, /Council.*Sol.*allowed/);
assert.match(qualifiedSkills.skillSupport, /started with Auto in Codex or OpenCode/);
assert.deepStrictEqual(qualifiedSkills.skillNames, ['council', 'sol-loop']);
assert.doesNotMatch(qualifiedSkills.summary, /pending/);
const unreviewed = text.library({ ...skillsData, installed: [{ ...skillVersion, fingerprint: 'imported-other-pin' }] })[0];
assert.match(unreviewed.skillSupport, /not qualified/);
assert.doesNotMatch(unreviewed.skillSupport, /Supported native discovery/);
assert.match(text.library({ installed: [skillVersion] })[0].skillSupport, /not qualified/);
console.log('PASS native skill support follows reviewed fingerprints and preserves unsupported routes');
