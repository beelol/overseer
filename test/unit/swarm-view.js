// Swarm summaries share the Agents tree without eagerly loading a large job backlog.
const assert = require('assert');
const path = require('path');
const Module = require('module');

class EventEmitter {
  constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; }
  fire() { for (const fn of this.listeners) fn(); }
}
class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
class ThemeIcon { constructor(id) { this.id = id; } }
class ThemeColor { constructor(id) { this.id = id; } }
// Swarm is behind `overseer.experimental.swarm` (AC-204); these checks run with it on.
const settings = { 'experimental.swarm': true };
const vscode = { EventEmitter, TreeItem, ThemeIcon, ThemeColor,
  workspace: { getConfiguration: () => ({ get: (key, fallback) => key in settings ? settings[key] : fallback }) },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: value => value, joinPath: (...parts) => ({ parts }) },
  MarkdownString: class { constructor(value) { this.value = value; } } };
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { Model, AgentsProvider } = require(path.resolve(__dirname, '../../extension/src/views.js'));
Module._load = originalLoad;

(async () => {
  const calls = [];
  const run = { id: 'sw-large', category: 'Backend audit', objective: 'Audit Atlas', status: 'running',
    created_ms: 1, updated_ms: 2, revision: 1, allowed_targets: ['profile-a'], policy: {},
    job_counts: { total: 100, by_status: { running: 32, reserved: 8, launching: 4, ready: 44, submitted: 8, blocked: 4 } },
    active_worker_processes: 32, registered_attempts: 32, queued_jobs: 12,
    director: { owner_status: 'active', process_status: 'running', overseer_run_id: 'director-0' },
    availability: { state: 'blocked', reason: 'no_allowed_target',
      observed_ms: Date.now() - 1000, expires_ms: Date.now() + 60000,
      allowance_windows: [{ pool_id: 'fixture-pool', window_id: 'week', unit: 'points',
        remaining_milli: 500, previous_remaining_milli: 100000, change_milli: -99500,
        observed_usable_milli: 500, confidence: 'exact' }],
      allowance_window_count: 1, allowance_windows_truncated: false },
    benefit: { decision: 'serial', reason: 'finishing_unaffordable', max_parallel_workers: 1 },
    account_selection: { reviewed_targets: ['profile-a'], eligible_profiles: ['profile-a'] },
    capacity: { provider_usage_state: 'mixed', source: 'shared_booking',
      current_constraint: { kind: 'worker_limit', worker_slots_used: 8,
        worker_slots_limit: 8, worker_slots_remaining: 0 },
      last_admission: { job_id: 'j032', target_id: 'fixture-a', status: 'blocked',
        reason: 'growth_wave_full', observed_ms: 123 },
      selected_targets: [{ id: 'fixture-a', harness: 'generic', profile_id: 'profile-a', attempts: 1 }],
      windows: [{ pool_id: 'fixture-pool', window_id: 'week', unit: 'points',
        allocation_milli: 6000, finishing_reserve_milli: 1200,
        outstanding_estimate_milli: 1000, measured_usage_milli: 2500,
        available_after_reserve_milli: 1300, usage_state: 'mixed' }] }, unconfirmed_exit_count: 0 };
  const jobs = Array.from({ length: 50 }, (_, n) => ({ id: `j${String(n).padStart(3, '0')}`,
    title: `Check route ${n}`, status: n < 32 ? 'reserved' : 'ready', attempt_count: n < 32 ? 1 : 0,
    plan_revision: 1, acceptance: 'Evidence', deps: [], resource_claims: [], run_id: run.id,
    deadline_at_ms: null, stop_reason: null,
    worker_runs: n === 0 ? [{ attempt_id: 'a0', overseer_run_id: 'worker-0',
      status: 'running', harness: 'generic', profile_id: null, model: null,
      workspace_id: 'ws-0', ended_ms: null }] : [] }));
  let swarmRuns = [run];
  const client = { request: async (method, params) => {
    calls.push([method, params]);
    if (method === 'state') return { tasks: [], runs: [], workspaces: [], profiles: [
      { id: 'profile-a', harness: 'generic', name: 'Personal account',
        account: { short: 'Plus · per…@example.com', label: 'Plus · personal@example.com' } },
    ], turns: {} };
    if (method === 'swarm.list') return { runs: swarmRuns, next_cursor: null };
    if (method === 'swarm.jobs' && params.status === 'blocked') return { jobs: Array.from({ length: 4 }, (_, n) =>
      ({ ...jobs[n], id: `blocked-${n}`, status: 'blocked' })), next_cursor: null };
    if (method === 'swarm.jobs') return params.cursor
      ? { jobs: jobs.map((job, n) => ({ ...job, id: `j${String(n + 50).padStart(3, '0')}` })), next_cursor: null }
      : { jobs, next_cursor: 'j049' };
    throw new Error(`unexpected ${method}`);
  } };
  // Off (the default): no Swarm request, no Swarms section.
  settings['experimental.swarm'] = false;
  const unavailable = new Model({ request: async () => { throw Error('not connected'); } });
  assert.strictEqual(unavailable.loaded,false,'the initial roster is a placeholder, not an authoritative empty state');
  await unavailable.refresh();assert.strictEqual(unavailable.loaded,false,'a failed first read cannot qualify the empty roster');
  const hidden = new Model(client);
  assert.strictEqual(hidden.loaded,false);
  await hidden.refresh(true);
  assert.strictEqual(hidden.loaded,true,'a successful state snapshot marks the roster authoritative');
  assert.equal(calls.filter(([method]) => method === 'swarm.list').length, 0, 'Swarm off: swarm.list is never requested');
  assert.equal(new AgentsProvider(hidden, { get: () => [], update: () => {} }).getChildren()
    .filter(node => node.swarm).length, 0, 'Swarm off: no instance folder');
  settings['experimental.swarm'] = true;
  const model = new Model(client);
  await model.refresh();
  const provider = new AgentsProvider(model, { get: () => [], update: () => {} });
  const swarm = provider.getChildren().find(node => node.swarm?.id === run.id);
  assert(swarm, 'actual named instance appears directly in the existing Agents tree');
  assert(!provider.getChildren().some(node => node.section === 'swarms' || node.item.label === 'Swarms'), 'no generic wrapper hides the instance');
  assert.equal(swarm.item.id, 'swarm:' + run.id);
  assert.equal(swarm.parent, undefined);
  assert.equal(swarm.item.iconPath.id, 'folder');
  assert.equal(calls.filter(([method]) => method === 'swarm.jobs').length, 0,
    'opening the sidebar must not load any job rows');
  assert.equal(swarm.item.label, 'Backend audit');
  assert.equal(swarm.item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed,
    'a large category should show its aggregate first');
  assert.match(swarm.item.description, /32 working/);
  assert.match(swarm.item.description, /12 queued/,
    'admitted jobs without a running worker are queued; the 32 working ones are not counted again');
  // The daemon's count wins: one running worker on a reserved job and one waiting reads 1 queued.
  const single = provider.swarmNode({ ...run, id: 'sw-single', job_counts: { total: 3, by_status: { reserved: 2, ready: 1 } },
    active_worker_processes: 1, queued_jobs: 1 });
  assert.match(single.item.description, /^1 working · 1 queued · 1 ready/, single.item.description);
  assert.match(swarm.item.description, /44 ready/);
  assert.match(swarm.item.description, /4 blocked/);
  assert.match(swarm.item.tooltip, /4 blocked/,
    'narrow sidebars must still expose the full aggregate on hover');
  assert.match(swarm.item.tooltip, /usage mixed/i);
  const firstPage = await provider.getChildren(swarm);
  assert.equal(firstPage.length, 53, 'director, capacity, 50 job rows and one next-page control');
  assert.equal(firstPage[0].item.label, 'Director');
  assert.equal(firstPage[0].item.command.command, 'overseer.selectRun');
  assert.deepEqual(firstPage[0].item.command.arguments, ['director-0']);
  assert.equal(firstPage[0].swarmMemberRunId, 'director-0');
  assert.equal(firstPage[1].item.label, 'Capacity');
  assert.match(firstPage[1].item.description, /usage mixed/i);
  const capacity = provider.getChildren(firstPage[1]);
  assert(capacity.some(row => /fixture-a/.test(row.item.label) && /Plus · per…@example\.com/.test(row.item.description)),
    'show the selected target and its actual account label');
  assert(capacity.some(row => /week/.test(row.item.label) && /finishing reserve/i.test(row.item.description)),
    'show frozen allocation and finishing reserve');
  assert(capacity.some(row => /serial/i.test(row.item.label) && /finishing unaffordable/i.test(row.item.description)),
    'show the recorded planning decision and reason');
  assert(capacity.some(row => /eligibility.*blocked/i.test(row.item.label) &&
    /no allowed target/i.test(row.item.description)),
    'show the recorded blocked eligibility reason');
  assert(capacity.some(row => /fixture-pool.*week/i.test(row.item.label) &&
    /0\.5 points.*down 99\.5 points/i.test(row.item.description) &&
    /exact/.test(row.item.tooltip) && /Last observed allowance/.test(row.item.accessibilityInformation.label)),
    'show the observed native-unit allowance drop without implying live usage');
  assert(capacity.some(row => /Current constraint: worker limit/i.test(row.item.label) &&
    /8 of 8/.test(row.item.description)), 'show the currently binding worker constraint');
  assert(capacity.some(row => /Measured usage/i.test(row.item.label) && /2\.5 points/.test(row.item.description)),
    'show settled measured usage separately');
  assert(capacity.some(row => /Estimated usage/i.test(row.item.label) && /1 point/.test(row.item.description)),
    'show unsettled estimates separately');
  assert(capacity.some(row => /Provider usage mixed/i.test(row.item.label)),
    'mixed measured and estimated usage must be explicit');
  assert(capacity.some(row => /last admission held/i.test(row.item.label) &&
    /growth wave full/i.test(row.item.description) && /j032/.test(row.item.tooltip)),
    'show the durable held admission as a past observation with its job and reason');
  assert(!capacity.some(row => /current limit/i.test(row.item.label)),
    'a past admission result cannot be mislabeled as the current constraint');
  run.availability.allowance_windows[0].confidence = 'estimated';
  const estimatedCapacity = provider.getChildren(firstPage[1]);
  assert(estimatedCapacity.some(row => /fixture-pool.*week/i.test(row.item.label) &&
    /estimated 0\.5 points/i.test(row.item.description) &&
    /estimated/.test(row.item.accessibilityInformation.label)),
    'estimate uncertainty must be visible without hovering and available to a screen reader');
  run.availability.allowance_windows[0].confidence = 'exact';
  run.availability.expires_ms = Date.now() - 1;
  const staleCapacity = provider.getChildren(firstPage[1]);
  assert(staleCapacity.some(row => /eligibility.*expired/i.test(row.item.label) &&
    /no allowed target/i.test(row.item.description)),
    'an expired eligibility observation must not be presented as current');
  assert(staleCapacity.some(row => /week.*expired/i.test(row.item.label)),
    'an expired allowance observation must be marked expired');
  run.availability.allowance_windows[0].remaining_milli = null;
  run.availability.allowance_windows[0].change_milli = null;
  run.availability.allowance_windows[0].confidence = 'unknown';
  const unknownCapacity = provider.getChildren(firstPage[1]);
  assert(unknownCapacity.some(row => /fixture-pool.*week/i.test(row.item.label) &&
    /unknown/.test(row.item.description) && !/0 points/.test(row.item.description)),
    'unknown allowance must not be displayed as zero');
  const beforeObservation = provider.signature();
  run.availability.observed_ms += 1000;
  assert.notEqual(provider.signature(), beforeObservation,
    'a newer availability observation must redraw the Agents tree even without a job change');
  run.benefit = { decision: 'parallel', reason: 'beneficial', max_parallel_workers: 3 };
  run.policy = { effective: { max_workers: 8 } };
  const scaledCapacity = provider.getChildren(firstPage[1]);
  assert(scaledCapacity.some(row => /planning: parallel/i.test(row.item.label) &&
    /3 of 8/.test(row.item.description) && /beneficial/.test(row.item.description)),
    'show why a beneficial batch is scaled below the worker ceiling');
  assert.equal(firstPage[2].item.iconPath.id, 'sync~spin');
  assert.equal(firstPage[2].item.description, 'working', 'a live worker must not be shown as merely reserved');
  assert.equal(firstPage[2].item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
  const workerRows = provider.getChildren(firstPage[2]);
  assert.equal(workerRows.length, 1);
  assert.equal(workerRows[0].item.command.command, 'overseer.selectRun');
  assert.deepEqual(workerRows[0].item.command.arguments, ['worker-0']);
  assert.equal(workerRows[0].swarmMemberRunId, 'worker-0');
  assert.equal(firstPage[34].item.iconPath.id, 'clock');
  assert.equal(calls.filter(([method]) => method === 'swarm.jobs').length, 1);
  assert.equal(calls.find(([method]) => method === 'swarm.jobs')[1].limit, 50);
  const secondPage = await provider.getChildren(firstPage[52]);
  assert.equal(secondPage.length, 50);
  assert.equal(secondPage[49].job.id, 'j099');
  assert.equal(calls.filter(([method]) => method === 'swarm.jobs').length, 2);
  provider.setSwarmStatusFilter('blocked');
  const blocked = await provider.getChildren(swarm);
  assert.equal(blocked.length, 6, 'director, capacity and four blocked jobs');
  assert(blocked.slice(2).every(row => row.job.status === 'blocked'));
  assert.equal(calls.findLast(([method]) => method === 'swarm.jobs')[1].status, 'blocked');
  run.status = 'stopping';
  run.unconfirmed_exit_count = 3;
  await model.refresh(true);
  const stoppingSwarm = provider.getChildren().find(node => node.swarm?.id === run.id);
  assert.match(stoppingSwarm.item.description, /3 exits unconfirmed/,
    'unconfirmed exits must not be conflated with active worker processes');
  const stoppingRows = await provider.getChildren(stoppingSwarm);
  assert(stoppingRows.some(row => row.item.label === '3 exits unconfirmed'),
    'the run details should show exit uncertainty separately');
  swarmRuns = [];
  await model.refresh(true);
  assert(!provider.getChildren().some(node => node.swarm),
    'explicit refresh should remove a run that no longer appears in the daemon list');

  const stateWithWorker = { tasks: [
    { id: 'swarm-task', title: 'Fixture worker', repo_root: '/repo', created_ms: 1 },
    { id: 'ordinary-task', title: 'Ordinary agent', repo_root: '/repo', created_ms: 2 },
  ], runs: [
    { id: 'worker-0', task_id: 'swarm-task', status: 'running', created_ms: 1,
      workspace_id: 'worker-ws', swarm_membership: { role: 'worker', run_id: 'sw-large', job_id: 'j000' } },
    { id: 'ordinary-0', task_id: 'ordinary-task', status: 'running', created_ms: 2,
      workspace_id: 'ordinary-ws' },
  ], workspaces: [
    { id: 'worker-ws', repo_root: '/repo', path: '/repo/workers/0' },
    { id: 'ordinary-ws', repo_root: '/repo', path: '/repo/ordinary' },
  ], profiles: [], turns: {} };
  const isolated = new Model({ request: async method => method === 'state' ? stateWithWorker : { runs: [] } });
  await isolated.refresh(true);
  const ordinary = new AgentsProvider(isolated, { get: () => [], update: () => {} });
  assert.deepEqual(ordinary.visibleTasks().map(task => task.id), ['ordinary-task'],
    'Swarm workers should appear under their category, not as duplicate ordinary agents');
  assert.equal(isolated.run('worker-0').id, 'worker-0', 'drilldown still needs the worker run');
  assert.equal(ordinary.nodeFor('worker-0'), undefined,
    'selecting a nested Swarm worker must not try to reveal a hidden ordinary-agent row');
  assert.equal(isolated.workspace('worker-ws').path, '/repo/workers/0',
    'drilldown still needs the worker workspace');
  assert.deepEqual(isolated.activeRuns().map(run => run.id), ['worker-0', 'ordinary-0'],
    'grouping Swarm workers must not remove them from the global activity count');
  stateWithWorker.runs.push(
    { id: 'director-0', task_id: 'director-task', status: 'running',
      swarm_membership: { role: 'director', run_id: 'sw-large' } },
    { id: 'worker-child', task_id: 'swarm-task', parent_run_id: 'worker-0', status: 'running' },
    { id: 'finished-worker', task_id: 'finished-task', status: 'completed',
      swarm_membership: { role: 'worker', run_id: 'sw-large', job_id: 'j001' } },
    { id: 'overseer-chat', task_id: 'private-task', status: 'running' },
  );
  stateWithWorker.oversight = { 'overseer-chat': { role: 'overseer' } };
  await isolated.refresh(true);
  assert.deepEqual(isolated.activeRuns().map(run => run.id),
    ['worker-0', 'ordinary-0', 'director-0', 'worker-child'],
    'global activity includes directors and nested workers, excluding finished runs and private chat');
  assert.deepEqual(isolated.activeRuns().filter(run => !run.parent_run_id).map(run => run.id),
    ['worker-0', 'ordinary-0', 'director-0'],
    'stop-all and background notices include Swarm roots without listing children twice');
  for (const run of stateWithWorker.runs) if (run.id !== 'overseer-chat') run.status = 'completed';
  await isolated.refresh(true);
  assert.equal(isolated.activeRuns().length, 0, 'activity returns to zero when the Swarm finishes');
  {
  // An old ACTIVE instance must not disappear behind twenty newer finished ones.
  // Every label and parent link comes from daemon data, not fabricated fleet groups.
  const older = { ...run, id: 'sw-older-active', category: 'Same named instance', status: 'running',
    director: { overseer_run_id: 'old-director', process_status: 'running' } };
  const sameName = { ...older, id: 'sw-recent-done', status: 'completed' };
  const recent = [sameName, ...Array.from({length:19}, (_,i) => ({ ...run, id:'done-'+i, category:'Finished '+i, status:'completed' }))];
  const state = { tasks:[{id:'old-task',title:'Actual worker',repo_root:'/actual',created_ms:1}, {id:'ordinary-task',title:'Ordinary unchanged',repo_root:'/ordinary',created_ms:1}],
    runs:[{id:'old-worker',task_id:'old-task',title:'Actual worker',harness:'generic',status:'running',swarm_membership:{role:'worker',run_id:older.id,job_id:'old-job'}},
      {id:'old-child',task_id:'old-task',parent_run_id:'old-worker',title:'Actual child',harness:'generic',status:'running'},
      {id:'old-grandchild',task_id:'old-task',parent_run_id:'old-child',title:'Actual grandchild',harness:'generic',status:'running'},
      {id:'old-director',task_id:'director-task',title:'Actual director',harness:'generic',status:'running',swarm_membership:{role:'director',run_id:older.id}},
      {id:'director-child',task_id:'director-task',parent_run_id:'old-director',title:'Director child',harness:'generic',status:'running'},
      {id:'ordinary',task_id:'ordinary-task',title:'Ordinary unchanged',harness:'generic',status:'running',created_ms:1}], workspaces:[],profiles:[],turns:{} };
  const observed=[];let metadataFailure=false,listFailure=false;
  const paged=new Model({request:async(method,params)=>{
    observed.push([method,params]);
    if(method==='state')return JSON.parse(JSON.stringify(state));
    if(method==='swarm.list'){if(listFailure)throw Error('summaries offline');assert(!params.cursor,'never scan finished history');return {runs:recent,next_cursor:'do-not-read-history'};}
    if(method==='swarm.get'){assert.equal(params.id,older.id);if(metadataFailure)throw Error('instance details offline');return {...older};}
    if(method==='swarm.jobs')return {jobs:[{id:'old-job',title:'Actual job',acceptance:'Keep hierarchy',status:'running',attempt_count:1,worker_runs:[{overseer_run_id:'old-worker',harness:'generic',status:'running'}]}],next_cursor:null};
    throw Error('Unexpected '+method);
  }});
  await paged.refresh(true);
  assert.equal(observed.filter(([m])=>m==='swarm.list').length,1,'never page through unrelated finished history');
  assert.deepEqual(observed.filter(([m])=>m==='swarm.get').map(([,p])=>p.id),[older.id],'resolve only the known missing active instance despite both worker/director membership');
  assert.equal(paged.swarms.length,21,'retain twenty recent summaries plus the actual older active instance');
  const remembered=[];const tree=new AgentsProvider(paged,{get:()=>[],update:(key,value)=>remembered.push([key,value])});
  const folders=tree.getChildren().filter(n=>n.item.label===older.category);
  assert.equal(folders.length,2,'same instance names remain two actual folders');
  assert.notEqual(folders[0].item.id,folders[1].item.id,'identity is the actual instance ID, not the label');
  assert.equal(observed.filter(([m])=>m==='swarm.jobs').length,0,'listing instances never eagerly fetches job backlog');
  const folder=folders.find(n=>n.swarm.id===older.id),instanceRows=await tree.getChildren(folder);
  const director=instanceRows.find(n=>n.swarmMemberRunId==='old-director');
  const directorChild=tree.getChildren(director)[0];
  assert.equal(directorChild.item.label,'Director child');assert.deepEqual(directorChild.item.command.arguments,['director-child']);
  const job=instanceRows.find(n=>n.job?.id==='old-job'),worker=tree.getChildren(job)[0];
  assert.strictEqual(tree.getParent(worker),job);assert.strictEqual(tree.getParent(job),folder);
  assert.equal(worker.item.label,'Actual worker');assert.deepEqual(worker.item.command.arguments,['old-worker']);
  const child=tree.getChildren(worker)[0],grandchild=tree.getChildren(child)[0];
  assert.equal(child.item.label,'Actual child');assert.strictEqual(tree.getParent(child),worker);assert.strictEqual(tree.getParent(grandchild),child);
  assert.deepEqual(child.item.command.arguments,['old-child'],'selected child keeps its exact actor, never the parent');
  assert.deepEqual(grandchild.item.command.arguments,['old-grandchild']);
  const ordinaryRepo=tree.getChildren().find(n=>n.repo==='/ordinary');
  assert.deepEqual(tree.getChildren(ordinaryRepo).map(n=>n.run.id),['ordinary'],'non-Swarm agents retain their repository hierarchy');
  assert(!tree.getChildren().some(n=>n.repo==='/actual'),'grouped workers are not duplicated as ordinary roots');
  tree.setCollapsed(folder,false);const stable=folder.item.id;older.category='Renamed actual instance';
  await paged.refresh(true);const refreshed=tree.getChildren().find(n=>n.swarm?.id===older.id);
  assert.equal(refreshed.item.id,stable);assert.equal(refreshed.item.label,older.category);
  assert.equal(refreshed.item.collapsibleState,vscode.TreeItemCollapsibleState.Expanded,'expansion survives source updates/renames');
  assert(remembered.some(([key,ids])=>key==='overseer.expandedSwarms'&&ids.includes(stable)));
  const signature=tree.signature();state.runs.find(r=>r.id==='old-grandchild').title='Updated real descendant';await paged.refresh(true);
  assert.notEqual(tree.signature(),signature,'hidden-from-ordinary descendants still redraw their actual Swarm subtree');
  metadataFailure=true;await paged.refresh(true);
  const unavailableFolder=tree.getChildren().find(n=>n.swarm?.id===older.id);
  assert.equal(unavailableFolder.item.label,older.category,'failed lookup retains only the last-known actual name');
  assert.equal(unavailableFolder.item.description,'Details unavailable');assert.match(unavailableFolder.item.tooltip,/Last-known/);
  const fallback=tree.getChildren(unavailableFolder);
  assert.deepEqual(fallback.map(n=>n.swarmMemberRunId).sort(),['old-director','old-worker'],'lookup failure must not silently hide current live actors');
  assert.deepEqual(fallback.find(n=>n.swarmMemberRunId==='old-worker').item.command.arguments,['old-worker']);
  assert.equal(fallback.find(n=>n.swarmMemberRunId==='old-worker').item.id,worker.item.id,'actor identity survives metadata failure');
  assert.equal(tree.getChildren(fallback.find(n=>n.swarmMemberRunId==='old-worker'))[0].run.id,'old-child');
  const coldUnavailable=new Model(paged.client);await coldUnavailable.refresh(true);
  const coldTree=new AgentsProvider(coldUnavailable,{get:()=>[],update(){}});
  const idOnly=coldTree.getChildren().find(n=>n.swarm?.id===older.id);
  assert.equal(idOnly.item.label,older.id,'without an authoritative prior name show only the actual instance ID');
  assert.equal(idOnly.item.description,'Details unavailable');assert(!idOnly.item.description.includes('working'));
  assert.equal(coldTree.getChildren(idOnly).length,2);
  state.runs.find(r=>r.id==='old-worker').status='completed';
  state.runs.find(r=>r.id==='old-director').status='completed';
  const beforeChildLookup=observed.filter(([method])=>method==='swarm.get').length;
  listFailure=true;await coldUnavailable.refresh(true);
  assert.equal(observed.filter(([method])=>method==='swarm.get').length,beforeChildLookup+1,'active native descendants retain the exact instance through terminal parents');
  assert.equal(coldTree.getChildren(coldTree.getChildren().find(n=>n.swarm?.id===older.id)).length,2,'failed summary list still cannot drop known active actors');
  }

  console.log('Swarm summaries stay compact; jobs load only when a run expands');
})().catch(error => { console.error(error); process.exit(1); });
