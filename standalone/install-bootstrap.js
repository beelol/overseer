// Called by the bounded native builder; the original VSIX and real extension are read-only here.
const fs=require('fs'),path=require('path');
// Each installed file and the recipe file it is copied from (STANDALONE-AC-01 reports both).
const SOURCES={'extensions/overseer-native-startup/package.json':'standalone/bootstrap-extension/package.json','extensions/overseer-native-startup/index.cjs':'standalone/bootstrap-extension/index.cjs',
 'extensions/overseer-native-startup/LICENSE':'extension/LICENSE','extensions/overseer-native-startup/icon.png':'docs/design/brand/overseer-app-icon.png'};
function install(appRoot,repoRoot){
 const main=path.join(appRoot,'extensions/overseer/package.json'),before=fs.readFileSync(main),target=path.join(appRoot,'extensions/overseer-native-startup');
 if(fs.existsSync(target))throw Error('Unexpected pre-existing native startup component.');
 const license=fs.readFileSync(path.join(repoRoot,'extension/LICENSE'),'utf8');if(!license.includes('\nSPDX-License-Identifier: MIT OR Apache-2.0\n'))throw Error('Review the actual Overseer license before packaging native startup support.');
 fs.cpSync(path.join(repoRoot,'standalone/bootstrap-extension'),target,{recursive:true});
 fs.writeFileSync(path.join(target,'LICENSE'),license);fs.copyFileSync(path.join(repoRoot,'docs/design/brand/overseer-app-icon.png'),path.join(target,'icon.png'));
 if(!before.equals(fs.readFileSync(main)))throw Error('Native startup changed the real extension manifest.');
 return Object.keys(SOURCES);
}
module.exports={install,SOURCES};
