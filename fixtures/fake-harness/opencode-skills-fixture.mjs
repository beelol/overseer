#!/usr/bin/env node
// Explicit synthetic protocol/capture host. Native discovery is qualified separately.
import fs from 'node:fs';
const args=process.argv.slice(2);
if(args[0]==='--version'){console.log('1.15.13-skills-fixture');process.exit(0)}
if (args[0] === 'debug' && args[1] === 'config') {
  // The account's resolved configuration names a local default model (the shape OpenCode 1.15.13
  // prints for `debug config`, src/config/config.ts), under Overseer's inline configuration.
  const inline = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
  process.stdout.write(JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'ollama/fixture-local',
    agent: {}, mode: {}, plugin: [], command: {}, ...inline, username: 'user' }, null, 2) + '\n');
  process.exit(0);
}
if(args[0]==='debug'&&args[1]==='skill'){
 const names=JSON.parse(process.env.MOD_SKILL_EXISTING||'[]');
 console.log(JSON.stringify(names.map(name=>({name,location:'/fixture/project/'+name+'/SKILL.md'}))));process.exit(0);
}
if(args[0]!=='run')throw Error('fixture supports run or metadata discovery only');
const config=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT||'{}');
fs.appendFileSync(process.env.MOD_SKILL_CAPTURE,JSON.stringify({argv:args,config,cwd:process.cwd()})+'\n');
// MOD_SKILL_USE=<skill>: the run loads that skill with OpenCode 1.15.13's skill tool, reported as
// that version reports it (its output and metadata.dir), then ends.
const use=process.env.MOD_SKILL_USE;
if(use){
 const path=await import('node:path');
 const root=(config.skills?.paths||[]).find(r=>fs.existsSync(path.join(r,use,'SKILL.md')));
 const dir=path.join(root,use);
 const text=fs.readFileSync(path.join(dir,'SKILL.md'),'utf8');
 const content=text.replace(/^---\n[\s\S]*?\n---\n/,'');
 fs.appendFileSync(process.env.MOD_SKILL_CAPTURE,JSON.stringify({served:dir,text})+'\n');
 const output=[`<skill_content name="${use}">`,`# Skill: ${use}`,'',content.trim(),'',`Base directory for this skill: file://${dir}`,
  'Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.','Note: file list is sampled.','','<skill_files>','','</skill_files>','</skill_content>'].join('\n');
 const out=o=>console.log(JSON.stringify({sessionID:'ses_skill_fixture',...o}));
 out({type:'step_start',part:{type:'step-start'}});
 out({type:'tool_use',part:{type:'tool',tool:'skill',callID:'call_skill_fixture',state:{status:'completed',input:{name:use},output,title:`Loaded skill: ${use}`,metadata:{name:use,dir}}}});
 out({type:'text',part:{type:'text',text:'Used.'}});
 out({type:'step_finish',part:{type:'step-finish',reason:'stop',cost:0,tokens:{total:1,input:1,output:0,reasoning:0,cache:{read:0,write:0}}}});
 process.exit(0);
}
await import('./opencode-mod-fixture.mjs');
