const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const config = fs.readFileSync(path.resolve(__dirname, '../../.config/nextest.toml'), 'utf8');
const overrides = config.split('[[profile.default.overrides]]').slice(1).map(block => block.split('[profile.release-exclusive]')[0]);
const heavy = overrides.filter(block => /test-group = 'heavy-fixtures'/.test(block) && /^priority = /m.test(block));
const expected = new Map([
  ['ac125_two_surfaces_answering_one_request_give_one_answer', 20],
  ['ac189_overseer_keeps_agents_on_task', 10],
  ['ac193_one_agent_watches_another', 10],
  ['ac200_what_agents_say_is_data', 10],
  ['ac83_a_simulated_wifi_toggle_is_seen_through_the_real_probes', 10],
  ['ac165_the_three_answers_over_fifty_requests', 15],
  ['ac172_an_attention_cue_waits_for_the_thought_and_nothing_overlaps', 15],
  ['ac173_twenty_requests_with_the_listener_writing_nothing_and_connecting_nowhere', 15],
]);
test('the eight prioritized long fixtures retain the shared three-slot cap and original priorities', () => {
  assert.match(config, /^heavy-fixtures = \{ max-threads = 3 \}$/m);
  assert.equal(heavy.length, 3);
  const actual = new Map();
  for (const block of heavy) {
    const priority = Number(block.match(/^priority = (\d+)$/m)[1]);
    for (const [, name] of block.matchAll(/test\(=([^)]*)\)/g)) {
      assert(!actual.has(name), `duplicate heavy selection: ${name}`);
      actual.set(name, priority);
    }
    assert.doesNotMatch(block, /threads-required|default-filter/);
  }
  assert.deepEqual(actual, expected);
});
test('timing and other resource groups remain outside the heavy cap', () => {
  for (const block of overrides.filter(block => /threads-required = 'num-test-threads'/.test(block))) assert.doesNotMatch(block, /heavy-fixtures/);
  const timing = config.split('[profile.release-exclusive]')[1];
  assert(timing, 'exclusive timing partition remains present');
  const burst = 'ac172_an_attention_cue_waits_for_the_thought_and_nothing_overlaps';
  for (const name of expected.keys()) if(name!==burst) assert(!timing.includes(name), `${name} belongs only to ordinary scheduling`);
  assert.equal(timing.split(burst).length-1,1,'the forty-agent attention burst runs once in the exclusive partition');
  const burstReservation=overrides.find(block=>block.includes('test(='+burst+')')&&block.includes("threads-required = 'num-test-threads'"));
  assert(burstReservation,'the burst retains its full-machine reservation');
  const ordinary=heavy.find(block=>block.includes(burst));
  assert(config.indexOf(burstReservation)<config.indexOf(ordinary),'exclusive first-match reservation overrides ordinary priority');
  assert.match(config, /^native-fixtures = \{ max-threads = 1 \}$/m);
  assert.match(config, /^terminal-fixtures = \{ max-threads = 3 \}$/m);
  assert.match(config, /^leak-timeout = \{ period = "500ms", result = "fail" \}$/m);
});

test('only the two real routing-inference deadline cases enter the exclusive partition', () => {
  const names = ['one_bounded_inference_call_supplies_requirements_and_cannot_claim_route_authority', 'unsafe_unavailable_or_over_budget_inference_pauses_without_worker_or_retry'];
  const inference = overrides.filter(block => block.includes('binary(auto_inference)'));
  assert.equal(inference.length, 1);
  const selected = [...inference[0].matchAll(/test\(=([^)]*)\)/g)].map(match => match[1]);
  assert.deepEqual(selected, names);
  assert.match(inference[0], /package\(overseerd\) & binary\(auto_inference\) &/);
  assert.match(inference[0], /^threads-required = 'num-test-threads'$/m);
  assert.match(inference[0], /^priority = -20$/m);
  const timing = config.split('[profile.release-exclusive]')[1];
  const line = timing.split('\n').find(line => line.includes('binary(auto_inference)'));
  assert(line);
  assert.deepEqual([...line.matchAll(/test\(=([^)]*)\)/g)].map(match => match[1]), names);
  assert.match(line, /package\(overseerd\) & binary\(auto_inference\) &/);
  const source = fs.readFileSync(path.resolve(__dirname, '../../daemon/tests/auto_inference.rs'), 'utf8');
  assert.deepEqual([...source.matchAll(/#\[test\]\s+fn (\w+)\(/g)].map(match => match[1]), names);
});

function lockedNames(file, helper) {
  const source=fs.readFileSync(path.resolve(__dirname,'../../'+file),'utf8');
  const tests=[...source.matchAll(/#\[test\]\s+fn (\w+)\([^)]*\)\s*\{/g)];
  return tests.filter((match,index)=>new RegExp('let\\s+\\w+\\s*=\\s*'+helper+'\\(\\)').test(source.slice(match.index,tests[index+1]?.index))).map(match=>match[1]).sort();
}
test('process-heavy groups retain exact source selections and exclusive reservations', () => {
  const goals=overrides.filter(block=>block.includes("binary(=goals)"));
  assert.equal(goals.length,2);assert.match(goals[1],/test-group = 'goal-fixtures'/);
  assert.match(config,/^goal-fixtures = \{ max-threads = 1 \}$/m);
  assert(lockedNames('daemon/tests/goals.rs','serial_goal_test').length>0,'real source lock remains present');
  for(const [binary,group]of [['overseer','heavy-fixtures'],['overseer_brain','brain-fixtures']]){
    const selected=overrides.filter(block=>block.includes('binary(='+binary+')'));
    assert.equal(selected.length,1,binary+' has one exact lock mapping');
    assert.match(selected[0],new RegExp("test-group = '"+group+"'"));
    assert.deepEqual([...selected[0].matchAll(/test\(=([^)]*)\)/g)].map(match=>match[1]).sort(),lockedNames('daemon/tests/'+binary+'.rs','heavy'),'only original heavy() callers acquire the group');
    assert.doesNotMatch(selected[0],/^priority = /m,'existing per-case scheduling priority remains authoritative');
    if(binary==='overseer'){
      assert.match(selected[0],/^threads-required = 1$/m,'each private overseer lab consumes one of the three shared heavy slots');
      assert.match(config,/^heavy-fixtures = \{ max-threads = 3 \}$/m,'the measured heavy queue remains bounded to three labs');
      const exclusive=overrides.find(block=>block.includes('test(=ac192_sixteen_agents_in_a_large_repository)')&&block.includes("threads-required = 'num-test-threads'"));
      assert(exclusive);assert(config.indexOf(exclusive)<config.indexOf(selected[0]),'AC192 keeps its stronger global reservation through first-match precedence');
    }
  }
  assert.match(config,/^brain-fixtures = \{ max-threads = 1 \}$/m);
  assert.match(config,/^mod-reference-fixtures = \{ max-threads = 1 \}$/m);
  const labs=overrides.filter(block=>block.includes('mods::references::tests::'));
  assert.equal(labs.length,1);assert.match(labs[0],/package\(overseerd\) & binary\(=overseerd\)/);assert.match(labs[0],/test-group = 'mod-reference-fixtures'/);
  const labSource=fs.readFileSync(path.resolve(__dirname,'../../daemon/src/mods/reference_lifetime_tests.rs'),'utf8');
  assert.match(labSource,/let _isolation = ISOLATION_LOCK/,'actual nested-lab isolation lock is mapped');
});

// Preserve the original observer and every continuation assertion while moving only
// this measured load-sensitive case, never the whole goals binary, out of overlap.
test('goal no-progress deadline has one exact exclusive reservation without widening its observer', () => {
  const name = 'ac224_no_progress_counts_three_real_continuations_not_initial_check';
  const selected = overrides.filter(block => block.includes('test(=' + name + ')'));
  assert.equal(selected.length, 1);
  assert.match(selected[0], /threads-required = 'num-test-threads'/);
  assert.match(selected[0], /test-group = 'goal-fixtures'/);
  const timing = config.split('[profile.release-exclusive]')[1];
  assert.equal(timing.split(name).length - 1, 1);
  const source = fs.readFileSync(path.resolve(__dirname, '../../daemon/tests/goals.rs'), 'utf8');
  assert.match(source, /fn until_observed[\s\S]*?Duration::from_secs\(20\)/);
});
