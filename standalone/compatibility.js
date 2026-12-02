const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function qualifiedExtensions(qualification={},artifact){
 const tested=qualification.extensions||[];
 if(!Array.isArray(tested))throw Error('Extension qualification must be a list.');
 if(!tested.length)return[];
 if(!artifact||qualification.sourceCommit!==artifact.overseerCommit||qualification.codeOssCommit!==artifact.base?.codeOssCommit||qualification.artifactVsixSha256!==artifact.vsixSha256)throw Error('Extension qualification must match this source, upstream commit and exact VSIX.');
 const identities=new Set();
 return tested.map(item=>{
  if(!item||typeof item.id!=='string'||!item.id||typeof item.version!=='string'||!item.version||!/^[a-f0-9]{64}$/.test(item.manifestSha256||'')||typeof item.license!=='string'||!item.license||typeof item.source!=='string'||!item.source||typeof item.evidence!=='string'||!item.evidence||!['passed','failed','unavailable'].includes(item.result))throw Error('Extension qualification needs its exact identity, manifest fingerprint, source, license, result and evidence.');
  const identity=item.id+'@'+item.version;if(identities.has(identity))throw Error('Duplicate extension qualification: '+identity);identities.add(identity);return item;
 });
}
function page(inventory,qualification={},artifact){
 const tested=qualifiedExtensions(qualification,artifact),bundledIds=new Set(inventory.map(item=>item.id+'@'+item.version));
 const entries=[...inventory,...tested.filter(item=>!bundledIds.has(item.id+'@'+item.version)).map(item=>({...item,external:true}))];
 const rows=entries.map(entry=>{
  const proof=tested.find(item=>item.id===entry.id&&item.version===entry.version&&item.manifestSha256===entry.manifestSha256);
  const result=proof?({'passed':'Qualified','failed':'Failed','unavailable':'Unavailable'})[proof.result]+': '+escape(proof.evidence):'Not yet qualified';
  return `<tr><td>${escape(entry.id)}${entry.external?' (external)':''}</td><td>${escape(entry.version)}</td><td>${escape(entry.license)}</td><td>${escape(entry.source||'Bundled upstream notices')}</td><td>${result}</td></tr>`;
 }).join('');
 const scope=tested.length?`<p>Qualification applies to Overseer ${escape(qualification.sourceCommit)}, Code OSS ${escape(qualification.codeOssCommit)} and VSIX SHA-256 ${escape(qualification.artifactVsixSha256)}.</p>`:'';
 return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Overseer extension compatibility</title><body><main><h1>Extension compatibility</h1><p>Open VSX is the configured public gallery. Local VSIX installation shows its source and license first. A declared license or successful install alone does not establish compatibility.</p>${scope}<table><thead><tr><th>Extension</th><th>Version</th><th>License</th><th>Source</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table><h2>Outside this release</h2><p>Microsoft Marketplace-only extensions, proprietary Microsoft remote/debug services, Remote SSH, Dev Containers, Codespaces, Settings Sync and Microsoft account services are not promised. Review each extension's actual license and supported platform.</p></main></body></html>`;
}
module.exports={page,qualifiedExtensions};
