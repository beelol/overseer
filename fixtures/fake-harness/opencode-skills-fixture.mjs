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
await import('./opencode-mod-fixture.mjs');
