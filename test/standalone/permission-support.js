const assert=require('assert'),fs=require('fs'),path=require('path');
function permissionMode(env,official){
 if(env.OVERSEER_UI_FOREGROUND==='1')throw Error('Permission qualification requires the coordinated hidden fixture.');
 const build=env.OVERSEER_STANDALONE_TEST_BUILD||env.OVERSEER_STANDALONE_ROOT;
 if(official&&build)throw Error('Official permission entry refuses a standalone artifact.');
 if(!official&&!build)throw Error('Supply an isolated standalone test build; official qualification has a separate entry.');
 if(!official&&(env.OVERSEER_PERMISSION_VSIX||env.OVERSEER_PERMISSION_VSIX_SHA256))throw Error('Native permission entry refuses an official reference override.');
 if(official){
  if(!env.OVERSEER_PERMISSION_VSIX||!/^([a-f0-9]{64})$/.test(env.OVERSEER_PERMISSION_VSIX_SHA256||''))throw Error('Official permission entry requires an explicit reference VSIX and full SHA256.');
  const code='/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
  if(env.OVERSEER_CODE&&env.OVERSEER_CODE!==code)throw Error('Official permission entry requires actual official Visual Studio Code.');
  return{build:undefined,vsix:env.OVERSEER_PERMISSION_VSIX,sha256:env.OVERSEER_PERMISSION_VSIX_SHA256,code};
 }
 return{build};
}
function permissionPoint(inner,frames,origin){
 assert(inner&&inner.w>0&&inner.h>0,'permission control must have real geometry');
 assert(typeof origin==='string'&&origin.startsWith('vscode-webview://'),'permission frame must have its actual webview origin');
 const found=frames.filter(frame=>frame.src?.startsWith(origin+'/')||frame.src===origin);
 assert.strictEqual(found.length,1,'permission control must match one exact rendered Agent frame');
 return{x:found[0].x+inner.x,y:found[0].y+inner.y};
}
function permissionEnvironment(s,inherited){
 if(s.standalone)return require('./editor-support').privateEnvironment(s,inherited);
 const root=fs.realpathSync(s.root),{privateDirectory}=require('./editor-support');
 assert(root===s.root&&path.dirname(root)===fs.realpathSync('/tmp')&&/^ovs-ui-/.test(path.basename(root)),'marked canonical permission fixture required');
 assert(JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'),'utf8')).pid===process.pid,'this process must own the permission fixture');
 assert(s.home===path.join(root,'overseer-home')&&s.profile===path.join(root,'profile')&&s.extensions===path.join(root,'extensions'),'official reference paths must stay private');
 const env={};for(const key of ['PATH','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(typeof inherited[key]==='string')env[key]=inherited[key];
 const home=path.join(root,'empty-system-home');
 Object.assign(env,{HOME:home,ZDOTDIR:path.join(home,'zsh-empty'),XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),BASH_ENV:'',ENV:'',SHELL:'/bin/zsh',
  OVERSEER_HOME:s.home,OVERSEER_SOCKET:path.join(root,'reference.sock'),OVERSEER_INSTANCE:'dev-permission-reference',OVERSEER_TEST_SYSTEM_HOME:home,
  OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-disabled',OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',OVERSEER_GATEWAY_MDNS:'off',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_OLLAMA_URL:'http://127.0.0.1:9'});
 for(const dir of [home,env.ZDOTDIR,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME])privateDirectory(root,dir);
 return env;
}
module.exports={permissionMode,permissionPoint,permissionEnvironment};
