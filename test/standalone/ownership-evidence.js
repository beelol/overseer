const assert=require('assert');
function assertBindings(value,expected){
 assert(value&&/^[a-f0-9]{24}$/.test(value.owner),'actual workspace owner unavailable');
 assert.strictEqual(value.observed.length,expected.length+1,'actual native window count must include exactly main plus owned roles');
 assert.deepStrictEqual(value.observed.map(win=>win.id).sort((a,b)=>a-b),value.bound.map(win=>win.id).sort((a,b)=>a-b),'complete actual native window ID set must match owned list');
 const owned=value.bound.filter(win=>win.role!=='main');
 assert.strictEqual(owned.length,expected.length,'all restored native roles must be bound');
 assert.strictEqual(new Set(owned.map(win=>win.id)).size,expected.length,'roles cannot share a native window');
 for(const role of expected){
  const matches=value.observed.flatMap(win=>win.surfaces.filter(surface=>surface?.role===role).map(surface=>({id:win.id,...surface})));
  assert.strictEqual(matches.length,1,'one actual presentation required for '+role);
  assert.strictEqual(matches[0].owner,value.owner,'foreign actual owner for '+role);
  assert(owned.some(win=>win.role===role&&win.id===matches[0].id),'bound native ID must match actual '+role);
 }
 return true;
}
function assertRetainedBindings(before,after,expected){
 assertBindings(before,expected);assertBindings(after,expected);
 const identity=value=>value.bound.map(win=>({role:win.role,id:win.id})).sort((a,b)=>a.role.localeCompare(b.role));
 assert.deepStrictEqual(after.observed.map(win=>win.id).sort((a,b)=>a-b),before.observed.map(win=>win.id).sort((a,b)=>a-b),'refusal must retain the SAME complete native window ID set');
 assert.deepStrictEqual(identity(after),identity(before),'refusal must retain the SAME actual native role/window IDs');
 return true;
}
module.exports={assertBindings,assertRetainedBindings};
