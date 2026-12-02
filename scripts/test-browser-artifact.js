'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const TRANSCRIPT_MARKER = 'Shipped Agent transcript contracts T01-T07 PASS (12 isolated theme/width contexts)';
function needed(names) { return names.includes('chat') || names.includes('narrow-chat'); }
function installedRoot(seed) {
  if (!seed || !fs.existsSync(seed)) return null;
  const roots = fs.readdirSync(seed).flatMap(name => {
    const dir = path.join(seed, name), manifest = path.join(dir, 'package.json');
    if (!fs.existsSync(manifest) || fs.lstatSync(dir).isSymbolicLink()) return [];
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    return pkg.publisher === 'beelol' && pkg.name === 'overseer' && fs.existsSync(path.join(dir, 'branch-diff/dist/review.js')) ? [dir] : [];
  });
  if (roots.length > 1) throw Error('Packaged browser contracts require one exact Overseer installation');
  return roots[0] || null;
}
async function runTranscript({ names, root, env, run }) {
  if (!needed(names)) return;
  const vsix = env.OVERSEER_TEST_UI_VSIX || path.join(root, 'extension', `overseer-${JSON.parse(fs.readFileSync(path.join(root, 'extension/package.json'))).version}.vsix`);
  let assets, extensionRoot = installedRoot(env.OVERSEER_TEST_UI_EXTENSION_SEED);
  try {
    if (!extensionRoot) {
      assets = fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-browser-artifact-'));
      // Use the actual packaged input. A missing asset/extraction fails a required stage.
      if (!await run('Prepare packaged browser assets', 'unzip', ['-q', vsix, 'extension/*', '-d', assets])) return false;
      extensionRoot = path.join(assets, 'extension');
    }
    return await run('Browser Agent transcripts (T01-T07)', process.execPath, ['test/ui/automatic-accounts.js', '--transcripts-only'], {
      env: { OVERSEER_BROWSER_EXTENSION_ROOT: extensionRoot,
        OVERSEER_TRANSCRIPT_EVIDENCE: path.join(root, '.test-all-logs', env.OVERSEER_TEST_RUN, 'browser-transcript') },
      okText: /Shipped Agent transcript contracts T01-T07 PASS \(12 isolated theme\/width contexts\)/,
    });
  } finally { if (assets) fs.rmSync(assets, {recursive:true, force:true}); }
}
module.exports = { needed, installedRoot, runTranscript, TRANSCRIPT_MARKER };

// B01 deliberately extracts the immutable VSIX instead of trusting an installed
// directory's package label. All renderer assets then come from the consumed ZIP.
async function runAgentNotices({names,options,only=[],root,env,run}) {
  const proof=require('./test-agent-notices-proof');
  if(!proof.replacement(names,options,only))return false;
  proof.validateLegacySource(root);
  const provenance=require('../extension/scripts/package-provenance');
  const source=provenance.capture(root);
  if(source.dirty||env.OVERSEER_TEST_SOURCE&&env.OVERSEER_TEST_SOURCE!==source.head)throw Error('B01 requires the same immutable source as this run');
  const runId=env.OVERSEER_TEST_RUN,runDir=path.join(root,'.test-all-logs',runId),evidence=path.join(runDir,'browser-agent-notices');
  if(!runId||fs.existsSync(evidence))throw Error('B01 evidence must be fresh for this run');
  fs.mkdirSync(evidence,{recursive:true,mode:0o700});
  const vsix=env.OVERSEER_TEST_UI_VSIX||path.join(root,'extension',`overseer-${JSON.parse(fs.readFileSync(path.join(root,'extension/package.json'))).version}.vsix`);
  const artifact=await require('./release-receipt').artifact(vsix);
  proof.assetHashes(artifact);
  const assets=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-browser-notices-'));
  try {
    if(!await run('Prepare Agent notice browser assets','unzip',['-q',vsix,'extension/*','-d',assets]))return false;
    return await run(proof.STAGE,process.execPath,['test/ui/automatic-accounts.js','--agent-notices-only'],{
      env:{OVERSEER_BROWSER_EXTENSION_ROOT:path.join(assets,'extension'),OVERSEER_AGENT_NOTICES_EVIDENCE:evidence},
      okText:/Shipped Agent notice contracts B01 PASS \(7 predicates, 7 negative oracles, 2 isolated contexts\)/,
      verifyResult:({startedMs,finishedMs,status,stdout})=>{
        if(status!==0||!stdout.includes(proof.MARKER))throw Error('B01 actual cohort did not finish green');
        if(require('./release-receipt').sha(fs.readFileSync(vsix))!==artifact.containerSha256)throw Error('B01 actual VSIX changed during cohort');
        provenance.assertUnchanged(root,source);
        proof.bind({runDir,runId,sourceCommit:source.head,artifact,startedMs,finishedMs});
        proof.consume({runDir,runId,sourceCommit:source.head,artifact,stageStartedMs:startedMs,stageFinishedMs:finishedMs});
        return true;
      },
    });
  } finally {fs.rmSync(assets,{recursive:true,force:true});}
}
module.exports.runAgentNotices=runAgentNotices;

async function runReviewWidth({names,options,only=[],root,env,run}) {
  const proof=require('./test-review-width-proof');
  if(!proof.replacement(names,options,only))return false;
  proof.validateLegacySource(root);
  const provenance=require('../extension/scripts/package-provenance');
  const source=provenance.capture(root);
  if(source.dirty||env.OVERSEER_TEST_SOURCE&&env.OVERSEER_TEST_SOURCE!==source.head)throw Error('B02 requires the same immutable source as this run');
  const runId=env.OVERSEER_TEST_RUN,runDir=path.join(root,'.test-all-logs',runId),evidence=path.join(runDir,'browser-review-width');
  if(!runId||fs.existsSync(evidence))throw Error('B02 evidence must be fresh for this run');
  fs.mkdirSync(evidence,{recursive:true,mode:0o700});
  const vsix=env.OVERSEER_TEST_UI_VSIX||path.join(root,'extension',`overseer-${JSON.parse(fs.readFileSync(path.join(root,'extension/package.json'))).version}.vsix`);
  const artifact=await require('./release-receipt').artifact(vsix);
  proof.assetHashes(artifact);
  const assets=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-browser-width-'));
  try {
    if(!await run('Prepare review width browser assets','unzip',['-q',vsix,'extension/*','-d',assets]))return false;
    return await run(proof.STAGE,process.execPath,['test/ui/automatic-accounts.js','--review-width-only'],{
      env:{OVERSEER_BROWSER_EXTENSION_ROOT:path.join(assets,'extension'),OVERSEER_REVIEW_WIDTH_EVIDENCE:evidence},
      okText:/Shipped review width contracts B02 PASS \(6 predicates, 6 negative oracles, 6 theme\/viewport audits\)/,
      verifyResult:({startedMs,finishedMs,status,stdout})=>{
        if(status!==0||!stdout.includes(proof.MARKER))throw Error('B02 actual cohort did not finish green');
        if(require('./release-receipt').sha(fs.readFileSync(vsix))!==artifact.containerSha256)throw Error('B02 actual VSIX changed during cohort');
        provenance.assertUnchanged(root,source);
        proof.bind({runDir,runId,sourceCommit:source.head,artifact,startedMs,finishedMs});
        proof.consume({runDir,runId,sourceCommit:source.head,artifact,stageStartedMs:startedMs,stageFinishedMs:finishedMs});
        return true;
      },
    });
  } finally {fs.rmSync(assets,{recursive:true,force:true});}
}
module.exports.runReviewWidth=runReviewWidth;
