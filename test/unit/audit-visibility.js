const assert=require('assert'),vm=require('vm');
const {auditExpression}=require('../ui/audit');
const missing=vm.runInNewContext(auditExpression({root:'.composer'}),{document:{querySelector:()=>({checkVisibility:()=>false})}});
assert.equal(missing.missing,'hidden .composer','hidden surfaces cannot pass as zero-text audits');
console.log('Presentation audit rejects hidden roots PASS');
