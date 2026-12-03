// STANDALONE-AC-05: an out-of-budget downstream change is refused before packaging.
// The budget is exactly four named patchsets; the owner approved the third (overseer-first-surface)
// and the fourth (file-window-tabs, tabs in the File window only, with its one workbench edit).
const assert=require('assert');
const {enforcePatchBudget}=require('../../standalone/release.js');
const WORKBENCH='out/vs/workbench/workbench.desktop.main.js';
const four=[{name:'first-paint-bootstrap',files:['package.json']},{name:'native-window-coordinator',files:['overseer-native/coordinator.mjs']},
 {name:'overseer-first-surface',files:['overseer-native/first-surface.cjs','overseer-native/first-surface-tokens.cjs','overseer-native/first-surface-mark.png']},
 {name:'file-window-tabs',files:['overseer-native/file-window-tabs.cjs',WORKBENCH]}];
assert.equal(enforcePatchBudget({downstreamPatchsets:four}),true,'the four named patchsets are within budget');
assert.equal(enforcePatchBudget({downstreamPatchsets:four.slice(0,3)}),true,'fewer named patchsets are within budget');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[...four,{name:'extra'}]}),/four-patchset budget was exceeded/,'a fifth patchset is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[four[0],four[1],four[2],four[2]]}),/four-patchset budget was exceeded/,'a repeated patchset name cannot hide a fifth change');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'workbench-hack'}]}),/four-patchset budget was exceeded/,'an unnamed patchset is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'first-paint-bootstrap',files:['out/vs/workbench/workbench.js']}]}),/Unreported workbench source change/,'a workbench file outside the patchsets is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'overseer-first-surface',files:['out/vs/code/electron-browser/workbench/workbench.html']}]}),/Unreported workbench source change/,'the first surface cannot edit the workbench document');
// The File window tabs edit belongs to its own patchset only, and allows no other workbench file.
for(const name of ['first-paint-bootstrap','native-window-coordinator','overseer-first-surface'])
  assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name,files:[WORKBENCH]}]}),/Unreported workbench source change/,`${name} cannot edit the workbench bundle`);
for(const file of ['out/vs/workbench/workbench.desktop.main.css','out/vs/code/electron-browser/workbench/workbench.html','out/main.js','out/vs/workbench/api/node/extensionHostProcess.js'])
  assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'file-window-tabs',files:[file]}]}),/Unreported workbench source change/,`file-window-tabs cannot edit ${file}`);
console.log('out-of-budget downstream changes are refused before packaging: PASS');
