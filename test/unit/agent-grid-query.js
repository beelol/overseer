const assert = require('assert');
const { query } = require('../../extension/media/agent-grid-state');
const runs = Array.from({length:12}, (_,i)=>({ id:`r${i}`, title:`Task ${i}`, status:i%2?'completed':'running', harness:i%2?'claude':'codex', workspace_id:'w', task_id:'t', created_ms:i, ended_ms:i%2?i+100:undefined, ...(i===3?{parent_run_id:'r0'}:{}) }));
const state = { runs, workspaces:[{id:'w',path:'/repo/real'}], tasks:[{id:'t'}], archived:[], overseer:{} };
let r = query(state, {}); assert.equal(r.total,12); assert.equal(r.runs.length,9); assert.equal(r.runs[0].id,'r11');
r = query(state,{page:1});assert.equal(r.runs.length,3);assert.equal(r.page,1);
r = query(state,{page:8,search:'real',status:'completed'});assert.equal(r.total,6);assert.equal(r.page,0);assert(r.runs.some(x=>x.parent_run_id==='r0'));
assert.equal(query(state,{search:'Claude Code task 3'}).runs[0].id,'r3');
assert.equal(query(state,{search:'Claude task 3'}).runs[0].id,'r3');
assert.equal(query(state,{search:'missing'}).pages,1);
assert.deepEqual(query({...state,overseer:{run_id:'r11'},archived:['t']},{}).runs,[]);
const tied={...state,runs:[{...runs[0],id:'b',created_ms:1},{...runs[0],id:'a',created_ms:1}]};
assert.deepEqual(query(tied,{}).runs.map(x=>x.id),['a','b']);
assert.equal(query({...state,tasks:[{id:'t',repo_root:'/canonical/project'}]},{search:'canonical project'}).total,12);
assert.equal(query(state,{sort:'oldest'}).runs[0].id,'r0');
const swarm={...runs[0],id:'swarm-worker',title:'Worker',swarm_membership:{role:'worker',run_id:'swarm',job_id:'job-1'}};
assert.equal(query({...state,runs:[...runs,swarm]},{search:'swarm job-1'}).runs[0].id,'swarm-worker');
assert.equal(query({...state,runs:[swarm],oversight:{'swarm-worker':{role:'overseer'}}},{}).runs.length,0);
const pinned={...state,pinned:['r0','r2','missing']};
assert.deepEqual(query(pinned,{}).runs.slice(0,2).map(r=>r.id),['r2','r0'],'pins bring older agents ahead of newer unpinned agents');
assert.equal(query(pinned,{sort:'name'}).runs[0].id,'r0','the chosen order applies within the pinned group');
assert.equal(query(pinned,{search:'task 11'}).runs[0].id,'r11','pins do not defeat an explicit filter');
assert.equal(query({...pinned,archived:['t']},{}).total,0,'pins cannot revive archived tasks');
assert.equal(query({...state,pinned:runs.map(r=>r.id)},{}).runs.length,9,'pins never exceed the nine-view page bound');
// AC-66: at most 3 by 3, and the pages count what the filters leave.
{
  const many = { ...state, runs: Array.from({ length: 23 }, (_, i) => ({ id: `m${i}`, title: `Job ${i}`, status: i % 2 ? 'completed' : 'running', harness: 'claude', workspace_id: 'w', task_id: 't', created_ms: i })) };
  const all = query(many, {}); assert.equal(all.size, 9); assert.equal(all.pages, 3); assert.equal(all.runs.length, 9);
  const working = query(many, { status: 'running' }); assert.equal(working.total, 12); assert.equal(working.pages, 2, 'pages follow the filtered count');
  assert.ok(working.runs.every(r => r.status === 'running') && working.runs.length === 9);
  const second = query(many, { status: 'running', page: 1 }); assert.equal(second.runs.length, 3); assert.ok(second.runs.every(r => r.status === 'running'), 'the second page is still filtered');
  assert.equal(query(many, { status: 'completed', page: 5 }).page, 1, 'a page past the filtered end is clamped to the last');
  const css = require('fs').readFileSync(require('path').join(__dirname, '../../extension/media/agent-grid.js'), 'utf8');
  assert.match(css, /ids\.size<=1\?1:ids\.size<=4\?2:3/, 'the board never has more than three columns');
}

for (let size = 1; size <= 9; size++) {
 const pages = Array.from({length: Math.ceil(runs.length / size)}, (_, page) => query(state, {size, page}));
 assert(pages.every(page => page.size === size && page.runs.length <= size));
 assert.deepEqual(pages.flatMap(page => page.runs), query(state, {}).runs.concat(query(state, {page:1}).runs), 'every agent remains reachable at each count');
}
for (const [size, expected] of [[0,1],[-1,1],[10,9],[1.5,9],['4',9],[null,9]]) assert.equal(query(state,{size}).size,expected);
assert.equal(query(state,{size:4,page:99}).page,2);
console.log('Agent grid filters, ordering, 1–9 page sizes, complete reachability and bounds PASS');
