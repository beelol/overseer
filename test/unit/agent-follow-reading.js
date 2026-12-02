// Same-file agent activity must refresh a user's chosen file without stealing its viewport.
const assert = require('assert'), Module = require('module');
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review');
Module._load = load;
const review = Object.create(Review.prototype), calls = [];
const session = { followShown: { runId: 'a', path: 'a.txt', source: 'user', line: 3 } };
Object.assign(review, {
  lastFile: new Map(), manager: { panelFor: () => ({ session }), postOverseer() {} },
  // Each edit shows at once here; agent-follow-queue covers the dwell between fast edits.
  followDwellMs: 0, head: { modeFor: () => 'follow' }, showFollow: async (id, target) => calls.push({ id, target }), log() {},
});
review.followAgent('a', { path: 'a.txt', line: 90 });
assert.equal(calls[0].target.source, 'user', 'same-file activity keeps the user selection');
assert.equal(calls[0].target.refresh, true, 'refresh does not reveal the agent line');
assert.equal(calls[0].target.line, 3);
assert.equal(review.lastFile.get('a').line, 90, 'Follow again still remembers the agent position');
review.followAgent('a', { path: 'b.txt', line: 12 });
assert.equal(calls[1].target.source, 'agent', 'moving to another file resumes following');
assert.equal(calls[1].target.path, 'b.txt');
session.followShown = { runId: 'a', path: 'a.txt', source: 'agent' };
review.followAgent('a', { path: 'a.txt', line: 8 });
assert.equal(calls[2].target.line, 8);
assert.equal(calls[2].target.refresh, undefined, 'ordinary Follow reveals new agent positions');
review.head.modeFor = () => 'audit';
review.followAgent('a', { path: 'c.txt', line: 4 });
assert.equal(calls.length, 3, 'Audit does not switch to Follow');
assert.equal(review.lastFile.get('a').path, 'c.txt');
console.log('Follow preserves same-file user reading, resumes on file changes, and respects Audit PASS');

review.head.modeFor=()=> 'follow';session.followShown={runId:'a',path:'a.txt',source:'agent',paused:true};
review.followAgent('a',{path:'c.txt',line:90});assert.equal(calls.at(-1).target.path,'a.txt','restored pause holds its saved file even when the agent changes files');assert.equal(calls.at(-1).target.paused,true);assert.equal(review.lastFile.get('a').path,'c.txt','paused activity still records the current agent target');
(async()=>{
 await review.followInit('a');assert.equal(calls.at(-1).target.paused,true,'automatic initialization never resumes');
 await review.followInit('a',{resume:true});assert.equal(calls.at(-1).target.path,'c.txt','explicit Follow resumes the newest actual target');assert(!calls.at(-1).target.paused);
 console.log('Restored Follow pauses across new activity until an explicit resume PASS');
 session.followShown={runId:'a',path:'a.txt',source:'user',paused:true};review.lastFile.set('a',{path:'b.txt',line:20});
 let release;const savedShow=review.showFollow;review.showFollow=async(id,target)=>{calls.push({id,target});if(target.path==='b.txt')await new Promise(resolve=>{release=resolve;});};
 const resume=review.followAgain('a');assert(!session.followShown,'explicit Resume clears held state synchronously before loading');
 review.followAgent('a',{path:'c.txt',line:50});assert.equal(calls.at(-1).target.path,'c.txt');assert(!calls.at(-1).target.paused,'concurrent activity cannot restore the old pause');
 release();await resume;review.showFollow=savedShow;
 console.log('Resume cannot be superseded by a new paused refresh PASS');
 review.manager.postFollow=()=>{};review.followSeq=0;review.model={run:()=>({capabilities:{}})};
 review.lastFile.clear();session.followShown={runId:'a',path:'a.txt',paused:true};review.head.defaultTarget=async()=>undefined;
 await review.followAgain('a');assert(!session.followShown,'no-target Resume also clears the old pause');
 let discover;review.head.defaultTarget=()=>new Promise(resolve=>{discover=resolve;});review.lastFile.clear();const pending=review.followAgain('a');review.followAgent('a',{path:'new.txt',line:70});discover({path:'old.txt'});await pending;assert.equal(calls.at(-1).target.path,'new.txt','activity during default discovery wins over its stale fallback');
})().catch(error=>{console.error(error);process.exitCode=1});
