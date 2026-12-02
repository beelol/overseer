#!/usr/bin/env node
// Real launchd RunAtLoad execution of a strictly private test-label job. No owner
// LaunchAgents files, model, credentials or production daemon are used.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {install,remove}=require('../../scripts/deploy-auto-job');
const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-job-native-'));
const home=path.join(root,'home'),repo=path.join(root,'source'),remote=path.join(root,'remote.git'),bin=path.join(root,'bin');
const label='dev.overseer.autodeploy.test-'+crypto.randomBytes(8).toString('hex'),target=`gui/${process.getuid()}/${label}`;
const realGit=cp.execFileSync('/usr/bin/which',['git'],{encoding:'utf8'}).trim();
const git=(cwd,...args)=>cp.execFileSync(realGit,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const executable=(name,body)=>{const file=path.join(bin,name);fs.writeFileSync(file,'#!'+process.execPath+'\n'+body,{mode:0o700});return file;};
let options;
(async()=>{try{
 assert.equal(process.platform,'darwin');fs.mkdirSync(home);fs.mkdirSync(repo);fs.mkdirSync(bin);git(repo,'init','-q','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@localhost');git(repo,'config','commit.gpgsign','false');fs.writeFileSync(path.join(repo,'README.md'),'private fixture');git(repo,'add','.');git(repo,'commit','-qm','fixture');git(repo,'init','-q','--bare',remote);git(repo,'remote','add','origin','https://github.com/fixture/overseer.git');git(repo,'config',`url.${remote}.insteadOf`,'https://github.com/fixture/overseer.git');git(repo,'push','-q','origin','main');const commit=git(repo,'rev-parse','HEAD');
 const shimGit=executable('git',`const r=require('child_process').spawnSync(${JSON.stringify(realGit)},['-c',${JSON.stringify(`url.${remote}.insteadOf=https://github.com/fixture/overseer.git`)},...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status??1);`);
 // Only the fixture wrapper can reach real launchd, and every target and plist
 // is rewritten to this random test label before launchctl is called.
 const launchctl=executable('launchctl',`const fs=require('fs'),cp=require('child_process');let args=process.argv.slice(2).map(a=>a.replaceAll('dev.overseer.autodeploy',${JSON.stringify(label)}));if(args[0]==='bootstrap'){const source=process.argv.at(-1),file=${JSON.stringify(path.join(root,'native.plist'))};fs.writeFileSync(file,fs.readFileSync(source,'utf8').replaceAll('dev.overseer.autodeploy',${JSON.stringify(label)}));args[args.length-1]=file;}const r=cp.spawnSync('/bin/launchctl',args,{stdio:'inherit',timeout:10000});process.exit(r.status??1);`);
 const gh=executable('gh',`console.log(JSON.stringify({sha:${JSON.stringify(commit)},statuses:[]}));`),code=executable('code',`throw Error('unverified native job cannot install');`);
 options={home,repo,launchctl,tools:{node:process.execPath,git:shimGit,gh,code}};
 const job=install(options),config=JSON.parse(fs.readFileSync(job.config));
 const deadline=Date.now()+20000;let state;
 while(Date.now()<deadline){try{state=JSON.parse(fs.readFileSync(path.join(config.stateDir,'state.json')));if(state.last_result&&JSON.parse(fs.readFileSync(path.join(config.stateDir,'checks.jsonl'),'utf8').trim().split('\n').at(-1)).status===state.last_result.status)break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 assert.ok(state?.last_result,'actual launchd must execute the finite entry');assert.equal(state.last_result.status,'unverified');assert.equal(state.notices.length,1);assert.equal(state.notices[0].commit,commit);
 const log=fs.readFileSync(path.join(config.stateDir,'checks.jsonl'),'utf8');assert.equal(JSON.parse(log.trim().split('\n').at(-1)).status,'unverified');
 remove(options);await new Promise(resolve=>setTimeout(resolve,300));
 console.log(JSON.stringify({passed:true,label,observed:'actual launchd RunAtLoad, exact unverified-main refusal, bounded private log and off cleanup',paidTurns:0}));
}finally{
 if(options){try{remove(options);}catch{}}
 cp.spawnSync('/bin/launchctl',['bootout',target],{stdio:'ignore',timeout:10000});
 const remaining=cp.spawnSync('/bin/launchctl',['print',target],{encoding:'utf8',timeout:10000});assert.notEqual(remaining.status,0,'private job must be removed');
 fs.rmSync(root,{recursive:true,force:true});
}})().catch(error=>{console.error(error);process.exitCode=1});
