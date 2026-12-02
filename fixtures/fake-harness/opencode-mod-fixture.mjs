#!/usr/bin/env node
// Synthetic OpenCode plugin host: it loads the exact run-local plugin generated
// by Overseer, executes one Bash tool once, and makes the post-hook output the
// next provider-visible text. No model, account, network or owner config is used.
import fs from 'node:fs';
const args=process.argv.slice(2);
if(args[0]==='--version'){console.log('1.15.13-mod-fixture');process.exit(0)}
if (args[0] === 'debug' && args[1] === 'config') {
  // The account's resolved configuration names a local default model (the shape OpenCode 1.15.13
  // prints for `debug config`, src/config/config.ts), under Overseer's inline configuration.
  const inline = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
  process.stdout.write(JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'ollama/fixture-local',
    agent: {}, mode: {}, plugin: [], command: {}, ...inline, username: 'user' }, null, 2) + '\n');
  process.exit(0);
}
if(args[0]!=='run'){console.error('fixture supports opencode run only');process.exit(2)}
const config=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT||'{}');
const plugins=Array.isArray(config.plugin)?config.plugin:[];
if(plugins.length>1)throw new Error('zero or one run-local plugin required');
let hooks=null;
if(plugins.length===1){
  const module=await import(plugins[0]);
  const factory=module.OverseerResultTransform;
  if(typeof factory!=='function')throw new Error('generated plugin export missing');
  hooks=await factory({});
}
const callID='call_native_fixture';
const command={command:'cargo test'};
const cancelled=args.join(' ').includes('cancelled cargo test');
const raw=process.env.MOD_NATIVE_REALISTIC==='1'?'running 120 tests\n'+Array.from({length:120},(_,i)=>`test suite::case_${i} ... ok\n`).join('')+'test result: ok. 120 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s\n':cancelled?'(no output)\n\n<shell_metadata>\nUser aborted the command\n</shell_metadata>\n':('running tests\n'.repeat(80))+'warning: keep this café λ warning\ntest result: ok. 120 passed; 0 failed; 3 skipped\n';
fs.appendFileSync(process.env.MOD_NATIVE_LOG,JSON.stringify({execution:1,command})+'\n');
const output={title:'cargo test',output:raw,metadata:{exit:cancelled?null:0,truncated:false}};
console.log(JSON.stringify({type:'step_start',part:{type:'step-start'}}));
if(hooks){
  await hooks['tool.execute.before']({tool:'bash',sessionID:'ses_mod_fixture',callID},{args:command});
  await hooks['tool.execute.after']({tool:'bash',sessionID:'ses_mod_fixture',callID},output);
}
fs.appendFileSync(process.env.MOD_NATIVE_LOG,JSON.stringify({after:output.output,metadata:output.metadata,cancelled})+'\n');
console.log(JSON.stringify({sessionID:'ses_mod_fixture',type:'tool_use',part:{type:'tool',tool:'bash',callID,state:{status:'completed',input:command,output:output.output}}}));
console.log(JSON.stringify({sessionID:'ses_mod_fixture',type:'text',part:{type:'text',text:`model received: ${output.output}`}}));
console.log(JSON.stringify({sessionID:'ses_mod_fixture',type:'step_finish',part:{type:'step-finish',reason:'stop',cost:0,tokens:{total:1,input:1,output:0,reasoning:0,cache:{read:0,write:0}}}}));
