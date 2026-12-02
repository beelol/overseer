// Explicit official-client run of exactly the same shared rendered permission journey.
require('./scenario-permission').run({official:true}).catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
