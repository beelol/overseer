// R13 in the actual coordinator: Open Overseer View must not take focus over an open quick input,
// also while no window of the app is focused (behind another app, or a hidden window).
const assert=require('assert'),{fixture}=require('../standalone/native-coordinator-fixture');
(async()=>{
 const f=fixture(),owner='a'.repeat(24),main=f.window(1,owner);let open=true;
 main.webContents.executeJavaScript=async expression=>/quick-input-widget/.test(expression)?open:false;
 await f.request(owner,'register',{role:'overseer'});
 f.focus(undefined);
 assert.strictEqual(await f.request(owner,'quickInput'),true,'the workspace\'s one window counts when no app window is focused');
 open=false;assert.strictEqual(await f.request(owner,'quickInput'),false);
 open=true;f.focus(main);assert.strictEqual(await f.request(owner,'quickInput'),true,'the focused window still counts');
 // Another workspace's focused window is never this workspace's quick input.
 const other=f.window(2,'b'.repeat(24));other.webContents.executeJavaScript=async()=>true;f.focus(other);
 assert.strictEqual(await f.request(owner,'quickInput'),false,'focus in another workspace answers nothing');
 console.log('quick input is seen in this workspace\'s window with or without app focus: PASS');
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
