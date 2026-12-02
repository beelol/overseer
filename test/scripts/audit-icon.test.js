const test=require('node:test'),assert=require('node:assert/strict');
const {iconOnlyControl,auditExpression}=require('../ui/audit');
test('readable words and numeric page labels name themselves, not glyph-only controls',()=>{
 for(const text of ['No','OK','Go','Yes','No \ueabf','7','12','1/9','10%'])assert.equal(iconOnlyControl(text),false,text);
 for(const text of ['','x','i','v','?','×','⋯','\ueabf','👨‍👩‍👧‍👦'])assert.equal(iconOnlyControl(text),true,text);
});
test('the expression used by native and browser audits contains the exact same classification oracle',()=>{
 assert(auditExpression().includes(iconOnlyControl.toString()));
});
