// Same actual editor assertions, explicit official private reference only.
const {run,describeError}=require('./scenario-editor');
run({official:true,phase:process.env.OVERSEER_EDITOR03_PHASE||'all'}).catch(error=>{console.error(describeError(error));process.exitCode=1;});
