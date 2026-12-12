#!/usr/bin/env node
// Synthetic protocol host only. Actual installed roots discovery is qualified separately.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
if (process.argv.includes('--version')) { console.log('codex-native-skills-fixture 0.1 (synthetic)'); process.exit(0); }
if (process.argv.includes('login')) { console.log('Logged in using ChatGPT (synthetic)'); process.exit(0); }
if (!process.argv.includes('app-server')) throw Error('app-server fixture only');
const mode=process.env.MOD_SKILL_MODE||'';
const capture=process.env.MOD_SKILL_CAPTURE;
let roots=[];
// Served as `codex app-server` serves it (stdio, or `--listen unix://`, one client per connection).
createRequire(import.meta.url)('./app-server-transport.js').serve(process.argv, output=>({close(){}, onLine(line){
 const m=JSON.parse(line);
 if(capture)fs.appendFileSync(capture,JSON.stringify({method:m.method,params:m.params,roots})+'\n');
 if(m.method==='initialize')output({id:m.id,result:{userAgent:'synthetic skill host'}});
 else if(m.method==='initialized')return;
 else if(m.method==='skills/list'){
  let skills=roots.flatMap(root=>fs.readdirSync(root).map(name=>({name:mode==='bare'?name:'tstack:'+name,path:path.join(root,name,'SKILL.md'),enabled:true,description:'Synthetic catalog entry'})));
  if(['conflict','qualified-conflict'].includes(mode)&&!roots.length)skills=[{name:mode==='qualified-conflict'?'tstack:council':'council',path:'/fixture/existing/council/SKILL.md',enabled:true}];
  if(mode==='missing'&&roots.length)skills.pop();
  if(mode==='foreign'&&roots.length)skills[0].path='/fixture/foreign/SKILL.md';
  output({id:m.id,result:{data:[{cwd:m.params.cwds[0],skills,errors:[]}]}});
 }else if(m.method==='skills/extraRoots/set'){
  if(mode==='unsupported')output({id:m.id,error:{code:-32601,message:'unsupported native roots method'}});
  else { roots=m.params.extraRoots;output({id:m.id,result:{}}); }
 }else if(m.method==='thread/start'||m.method==='thread/resume'){
  output({id:m.id,result:{thread:{id:m.params.threadId||'thr_skills_fixture'}}});
 }else if(m.method==='turn/start'){
  const finish=()=>{
   output({id:m.id,result:{turn:{id:'turn_skills_fixture'}}});
   output({method:'turn/started',params:{threadId:m.params.threadId,turn:{id:'turn_skills_fixture'}}});
   // MOD_SKILL_USE=<skill>: the turn reads that skill's SKILL.md, reported as the installed Codex
   // reports a read (../codex-skill-read/command-item.json).
   const use=process.env.MOD_SKILL_USE;
   const root=use&&roots.find(r=>fs.existsSync(path.join(r,use,'SKILL.md')));
   if(root){
    const file=path.join(root,use,'SKILL.md');
    const text=fs.readFileSync(file,'utf8');
    if(capture)fs.appendFileSync(capture,JSON.stringify({served:file,text})+'\n');
    output({method:'item/completed',params:{threadId:m.params.threadId,turnId:'turn_skills_fixture',item:{type:'commandExecution',id:'call_skill_read',
     command:`/bin/zsh -lc 'cat ${file}'`,cwd:process.cwd(),status:'completed',exitCode:0,aggregatedOutput:text,
     commandActions:[{type:'read',command:`cat ${file}`,name:'SKILL.md',path:file}]}}});
   }
   output({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id:'turn_skills_fixture',status:'completed',error:null}}});
  };
  if(mode==='hold') { const timer=setInterval(()=>{if(fs.existsSync(process.env.MOD_SKILL_RELEASE)){clearInterval(timer);finish();}},20); }
  else finish();
 }else output({id:m.id,error:{code:-32601,message:'fixture has no such method'}});
}}));
