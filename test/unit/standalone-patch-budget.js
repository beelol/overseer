// STANDALONE-AC-05: an out-of-budget downstream change is refused before packaging.
// The budget is exactly three named patchsets; the owner approved the third (overseer-first-surface).
const assert=require('assert');
const {enforcePatchBudget}=require('../../standalone/release.js');
const three=[{name:'first-paint-bootstrap',files:['package.json']},{name:'native-window-coordinator',files:['overseer-native/coordinator.mjs']},
 {name:'overseer-first-surface',files:['overseer-native/first-surface.cjs','overseer-native/first-surface-tokens.cjs','overseer-native/first-surface-mark.png']}];
assert.equal(enforcePatchBudget({downstreamPatchsets:three}),true,'the three named patchsets are within budget');
assert.equal(enforcePatchBudget({downstreamPatchsets:three.slice(0,2)}),true,'fewer named patchsets are within budget');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[...three,{name:'extra'}]}),/three-patchset budget was exceeded/,'a fourth patchset is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[three[0],three[1],three[1]]}),/three-patchset budget was exceeded/,'a repeated patchset name cannot hide a fourth change');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'workbench-hack'}]}),/three-patchset budget was exceeded/,'an unnamed patchset is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'first-paint-bootstrap',files:['out/vs/workbench/workbench.js']}]}),/Unreported workbench source change/,'a workbench file outside the patchsets is refused');
assert.throws(()=>enforcePatchBudget({downstreamPatchsets:[{name:'overseer-first-surface',files:['out/vs/code/electron-browser/workbench/workbench.html']}]}),/Unreported workbench source change/,'the first surface cannot edit the workbench document');
console.log('out-of-budget downstream changes are refused before packaging: PASS');
