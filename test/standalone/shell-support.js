const assert=require('assert'),fs=require('fs'),path=require('path');
const presentationKeys=['telemetry.telemetryLevel','update.mode','workbench.startupEditor','workbench.editor.showTabs','breadcrumbs.enabled','workbench.secondarySideBar.defaultVisibility','chat.disableAIFeatures','workbench.editor.editorActionsLocation','workbench.activityBar.location','window.restoreWindows','files.hotExit','workbench.colorTheme','window.openFoldersInNewWindow','window.openFilesInNewWindow'];
function shellMode(env){
 const build=env.OVERSEER_STANDALONE_TEST_BUILD||env.OVERSEER_STANDALONE_ROOT;
 if(!build)throw Error('Supply an isolated standalone artifact, never an owner profile.');
 if(env.OVERSEER_STANDALONE_TEST_BUILD&&env.OVERSEER_STANDALONE_ROOT&&path.resolve(env.OVERSEER_STANDALONE_TEST_BUILD)!==path.resolve(env.OVERSEER_STANDALONE_ROOT))throw Error('Standalone artifact flags disagree.');
 if(env.OVERSEER_UI_FOREGROUND==='1')throw Error('Shell qualification requires its coordinated hidden fixture.');
 if(!env.OVERSEER_SHELL12_BASELINE_BEFORE)throw Error('Root-provided metadata-only before baseline is required; child never reads owner files.');
 return{build,before:env.OVERSEER_SHELL12_BASELINE_BEFORE};
}
function normalizeBaseline(value){
 assert(Number.isFinite(Date.parse(value?.capturedAt)),'baseline capturedAt required');
 assert(Number.isSafeInteger(value?.productionDaemon?.pid)&&value.productionDaemon.pid>1,'actual production daemon PID required');
 assert(typeof value.productionDaemon.build==='string'&&/^[a-f0-9]{12}$/.test(value.productionDaemon.build),'baseline production build must be the exact public12hex identity');
 const vscodeUser={};
 for(const key of ['settings','keybindings']){const item=value.vscodeUser?.[key];assert(typeof item?.exists==='boolean','baseline existence required');assert(item.exists?/^[a-f0-9]{64}$/.test(item.sha256||''):item.sha256===null,'baseline must contain only existence/hash evidence');vscodeUser[key]={exists:item.exists,sha256:item.sha256};}
 return{capturedAt:value.capturedAt,productionDaemon:{pid:value.productionDaemon.pid,build:value.productionDaemon.build},vscodeUser};
}
function readBaseline(file){
 assert(typeof file==='string'&&path.isAbsolute(file),'baseline path must be absolute before filesystem access');
 const lexical=path.resolve(file);
 assert(lexical.startsWith('/private/tmp/')||lexical.startsWith('/tmp/'),'baseline must be a private temporary JSON path before filesystem access');
 assert(!fs.lstatSync(lexical).isSymbolicLink(),'baseline file cannot be a symlink');
 const real=fs.realpathSync(lexical);assert(real.startsWith('/private/tmp/'),'baseline must be root-provided private temporary JSON, never an owner settings path');
 const stat=fs.statSync(real);assert(stat.isFile()&&stat.size<=65536,'bounded metadata baseline required');
 return normalizeBaseline(JSON.parse(fs.readFileSync(real,'utf8')));
}
function assertBaselineUnchanged(before,after){
 const a=normalizeBaseline(before),b=normalizeBaseline(after);assert(Date.parse(b.capturedAt)>=Date.parse(a.capturedAt),'after baseline must follow before');
 assert.deepStrictEqual(b.productionDaemon,a.productionDaemon,'production PID/build changed');assert.deepStrictEqual(b.vscodeUser,a.vscodeUser,'owner settings/keybindings metadata changed');return true;
}
function presentationDefaults(built,buildRoot){
 assert(path.resolve(built.profile).startsWith(path.resolve(buildRoot)+path.sep),'presentation profile must belong to the candidate before filesystem access');
 const root=fs.realpathSync(buildRoot),file=fs.realpathSync(path.join(built.profile,'User/settings.json'));assert(file.startsWith(root+path.sep),'presentation seed must belong to the candidate');
 const source=JSON.parse(fs.readFileSync(file,'utf8')),selected={};
 for(const key of presentationKeys)if(Object.hasOwn(source,key))selected[key]=source[key];
 assert(Object.hasOwn(selected,'workbench.editor.showTabs')&&Object.hasOwn(selected,'breadcrumbs.enabled'),'candidate must carry its actual generated presentation defaults');
 return selected;
}
function visiblePrimary(frames,origin){
 if(typeof origin!=='string'||!origin.startsWith('vscode-webview://'))return false;
 const matches=frames.filter(frame=>frame.src===origin||frame.src?.startsWith(origin+'/'));
 return matches.length===1&&matches[0].visible===true;
}
function assertSameLayout(before,after){
 assert(before.length>0&&before.length===after.length,'visible editor group count changed');
 for(let i=0;i<before.length;i++)for(const key of ['x','y','width','height'])assert(Number.isFinite(after[i][key])&&Math.abs(before[i][key]-after[i][key])<=1,'restored editor layout changed');
 return true;
}
module.exports={assertSameLayout,visiblePrimary,shellMode,normalizeBaseline,readBaseline,assertBaselineUnchanged,presentationDefaults};
