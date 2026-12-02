// B10: the owner's own Stop is one neutral Audit row, "Stopped by you"; the harness's report of the
// interrupted turn is not a red "error · Interrupted · Failed". Real errors still show as errors.
const assert=require('assert');
const Activity=require('../../extension/media/agent-activity');
const ev=(seq,kind,payload,run='r-1')=>Activity.project({seq,ts:1000+seq,run_id:run,kind,source:kind==='error'?'harness':'user',payload});
const timeline=events=>{const t=new Activity.Timeline();for(const e of events)if(Activity.accepts(e))t.add(e,'Claude Code');return t.rows().filter(row=>row.kind!=='turn');};
const stopped=[ev(1,'turn_started',{turn:{n:1,prompt:'Refactor the server into routes'}}),ev(2,'status',{status:'running'}),
 ev(3,'interrupt_requested',{by:'owner'}),ev(4,'error',{class:'other',message:'interrupted',semantic_authority:false}),
 ev(5,'turn_done',{ok:false,summary:'interrupted'}),ev(6,'status',{status:'interrupted'})];
let rows=timeline(stopped);
assert(!rows.some(row=>row.state==='failed'),`no failed row for the owner's Stop: ${JSON.stringify(rows)}`);
assert(!rows.some(row=>row.title==='error'),'the harness echo of the Stop is not an error row');
const stop=rows.find(row=>row.title==='stopped');
assert(stop&&stop.detail==='Stopped by you'&&stop.state==='interrupted',`one neutral "Stopped by you": ${JSON.stringify(stop)}`);
// A Stop Overseer asked for (an Auto budget) is neutral too, and says who.
rows=timeline([ev(1,'turn_started',{turn:{n:1,prompt:'x'}}),ev(2,'interrupt_requested',{reason:'auto_execution_budget'}),ev(3,'error',{class:'other',message:'interrupted',semantic_authority:false})]);
assert.deepStrictEqual(rows.map(r=>[r.title,r.detail,r.state]),[['stopped','Stopped by Overseer (auto execution budget)','interrupted']]);
// A real failure after a Stop (a usage limit) and an error with no Stop both stay errors.
rows=timeline([...stopped.slice(0,3),ev(4,'error',{class:'quota',message:'usage limit',semantic_authority:true})]);
assert(rows.some(row=>row.title==='error'&&row.state==='failed'),'an authoritative error after a Stop is still shown');
rows=timeline([ev(1,'turn_started',{turn:{n:1,prompt:'x'}}),ev(2,'error',{class:'other',message:'boom',semantic_authority:false})]);
assert(rows.some(row=>row.title==='error'&&row.state==='failed'),'an error without a Stop is a failure');
// The next turn starts clean: its errors are not folded into the earlier Stop.
rows=timeline([...stopped,ev(7,'turn_started',{turn:{n:2,prompt:'again'}}),ev(8,'error',{class:'other',message:'boom',semantic_authority:false})]);
assert.strictEqual(rows.filter(row=>row.title==='error').length,1,'a later turn\'s error is shown');
console.log('Audit: the owner\'s Stop is a neutral "Stopped by you"; real errors stay errors PASS');
