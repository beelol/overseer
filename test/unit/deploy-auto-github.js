// Reproduces an old gh earlier on PATH accepting --version but lacking api.
// Exercise real install/configuration with private Git and inert launchctl.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const {install,remove}=require('../../scripts/deploy-auto-job');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-job-gh-'))),priorPath=process.env.PATH;
const realGit=cp.execFileSync('/usr/bin/which',['git'],{encoding:'utf8'}).trim();
const git=(cwd,...args)=>cp.execFileSync(realGit,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const exe=(file,body,interpreter=process.execPath)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'#!'+interpreter+'\n'+body,{mode:0o700});return file;};
try{
 const repo=path.join(root,'source'),remote=path.join(root,'remote.git');fs.mkdirSync(repo);git(repo,'init','-q','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@localhost');git(repo,'config','commit.gpgsign','false');fs.writeFileSync(path.join(repo,'README.md'),'fixture');git(repo,'add','.');git(repo,'commit','-qm','fixture');git(repo,'init','--bare','-q','-b','main',remote);git(repo,'push','-q',remote,'main');git(repo,'remote','add','origin','https://github.com/fixture/overseer.git');
 const transport=exe(path.join(root,'tools/git'),`const r=require('child_process').spawnSync(${JSON.stringify(realGit)},['-c',${JSON.stringify(`url.${remote}.insteadOf=https://github.com/fixture/overseer.git`)},...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status??1);`);
 // These inert CLI responders need no V8 startup inside the real five-second probe.
 const old=exe(path.join(root,'old/gh'),`if [ "$1" = api ]; then printf '%s\\n' 'unknown command api' >&2; exit 1; fi
printf '%s\\n' 'gh version 0.5.5'`, '/bin/sh');
 const current=exe(path.join(root,'current/gh'),`if [ "$1" = api ] && [ "$2" = --help ]; then exit 0; fi
exit 2`, '/bin/sh');
 process.env.PATH=[path.dirname(old),path.dirname(current),'/usr/bin','/bin'].join(path.delimiter);
 const options=home=>{fs.mkdirSync(home);return {home,repo,launchctl:'/usr/bin/true',platform:'darwin',tools:{node:process.execPath,git:transport,npm:'/usr/bin/true',cargo:'/usr/bin/true',rustc:'/usr/bin/true',code:'/usr/bin/true'}};};
 const first=options(path.join(root,'first')),job=install(first),config=JSON.parse(fs.readFileSync(job.config));
 assert.equal(config.gh,current,'job must select API-capable gh, not an obsolete first PATH hit');remove(first);
 const explicit=options(path.join(root,'explicit'));explicit.tools.gh=old;
 assert.throws(()=>install(explicit),/GitHub CLI.*api/i,'an explicitly supplied incompatible CLI must fail before job installation');
 assert.equal(fs.existsSync(path.join(explicit.home,'Library/LaunchAgents/dev.overseer.autodeploy.plist')),false);
 console.log('PASS skip legacy gh on PATH, capture capable absolute executable, refuse explicit incompatible CLI without installing a job');
}finally{process.env.PATH=priorPath;fs.rmSync(root,{recursive:true,force:true});}
