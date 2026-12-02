// Explicit official reference; never falls back from a failed native fixture.
require('./scenario-parity-surfaces').run({official:true}).catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
