// Functional filesystem fixture only, explicitly NOT crash-safe exchange proof.
// Actual macOS atomicity is checked separately with the macOS system bridge.
const fs=require('fs'),path=require('path');
module.exports=(first,second)=>{const temporary=path.join(path.dirname(first),'.fixture-swap-'+require('crypto').randomUUID());fs.renameSync(first,temporary);fs.renameSync(second,first);fs.renameSync(temporary,second);};
