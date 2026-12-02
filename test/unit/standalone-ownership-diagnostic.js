// Diagnostic evidence validator must reject incomplete/foreign/wrong-native observations.
const assert=require('assert'),{assertBindings,assertRetainedBindings}=require('../standalone/ownership-evidence');
const owner='a'.repeat(24),expected=['agent:a','agent:b','grid','overseer'];
const fixture=()=>({owner,bound:[{id:1,role:'main'},...expected.map((role,i)=>({id:i+2,role}))],observed:[...expected.map((role,i)=>({id:i+2,surfaces:[{role,owner}]})),{id:1,surfaces:[]}]});
assertBindings(fixture(),expected);
let value=fixture();value.observed[2].surfaces[0].owner='b'.repeat(24);assert.throws(()=>assertBindings(value,expected),/foreign/);
value=fixture();value.bound[3].id=99;assert.throws(()=>assertBindings(value,expected),/native window ID/);
value=fixture();value.bound.pop();assert.throws(()=>assertBindings(value,expected),/native window ID/);
value=fixture();value.observed[0].surfaces.push({...value.observed[0].surfaces[0]});assert.throws(()=>assertBindings(value,expected),/one actual/);
value=fixture();value.bound[3].id=value.bound[2].id;assert.throws(()=>assertBindings(value,expected),/native window ID/);
value=fixture();value.bound[3].id=99;value.observed[2].id=99;assertBindings(value,expected);assert.throws(()=>assertRetainedBindings(fixture(),value,expected),/SAME complete native/);
assertRetainedBindings(fixture(),fixture(),expected);
console.log('ownership diagnostic refuses foreign/missing/duplicate/wrong native evidence: PASS');
