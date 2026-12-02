// Execute the actual focus dispatch, acknowledgement and scope guard across renderer loss.
const assert=require('assert'),{fixture}=require('../standalone/native-coordinator-fixture');
const A='a'.repeat(24);
(async()=>{
 // Real navigation during renderer acknowledgement must not authorize a host transfer.
 const ack=fixture(),am=ack.window(40,A),aa=ack.window(41,A,{parent:am,role:'grid'});
 await ack.request(A,'register',{role:'overseer'});await ack.request(A,'bind',{role:'grid'});let acknowledge;
 aa.webContents.executeJavaScript=expression=>expression==='document.hasFocus()'?Promise.resolve(true):new Promise(resolve=>{acknowledge=resolve;});
 const focusing=ack.request(A,'focus',{role:'grid'});assert(acknowledge);am.webContents.emit('render-process-gone');acknowledge(true);
 await assert.rejects(()=>focusing,/document changed/,'old renderer ack cannot restore revoked main authority');
 // Nor can the final all-document focus reads outlive a target document.
 await ack.request(A,'register',{role:'overseer'});aa.webContents.executeJavaScript=async()=>true;let read;
 am.webContents.executeJavaScript=()=>new Promise(resolve=>{read=resolve;});const finishing=ack.request(A,'focus',{role:'grid'});
 for(let i=0;i<20&&!read;i++)await Promise.resolve();assert(read);aa.webContents.emit('render-process-gone');read(false);
 await assert.rejects(()=>finishing,/document changed/,'final focus scan must recheck live role/scope');
 console.log('awaited focus replies cannot authorize a changed workspace document: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
