// Compile and execute actual Foundation-only menu routing without opening a native menu.
// Run explicitly on macOS, outside automatic Node-unit discovery.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const top=fs.mkdtempSync(path.join(os.tmpdir(),'ovs-menu-routing-'));
try{
 const source=fs.readFileSync(path.resolve(__dirname,'../../extension/menubar/main.swift'),'utf8');
 const snapshot=source.slice(source.indexOf('struct Waiting {'),source.indexOf('// MARK: - Drawing'));
 const flags=[],inc='/Library/Developer/CommandLineTools/usr/include/swift';
 if(fs.existsSync(path.join(inc,'module.modulemap'))&&fs.existsSync(path.join(inc,'bridging.modulemap'))){
  fs.writeFileSync(path.join(top,'empty.modulemap'),'');const overlay=path.join(top,'overlay.yaml');
  fs.writeFileSync(overlay,JSON.stringify({version:0,'case-sensitive':'false',roots:[{type:'directory',name:inc,contents:[{type:'file',name:'module.modulemap','external-contents':path.join(top,'empty.modulemap')}]}]}));
  flags.push('-vfsoverlay',overlay,'-Xcc','-ivfsoverlay','-Xcc',overlay);
 }
 const file=path.join(top,'main.swift');fs.writeFileSync(file,'import Foundation\n'+snapshot+`
let schemes = ["vscode","vscode-insiders","vscodium","vscode-oss","code-oss","overseer-dev-app","overseer-desktop"]
assert(Snapshot.editorSchemes == schemes)
for scheme in schemes {
 let snapshot = Snapshot(["uri_scheme":scheme])
 for action in ["open-center","open-workspace","talk","open-agent"] {
  let url=URLComponents(string:snapshot.editorURL(action))!
  assert(url.scheme == scheme && url.host == "beelol.overseer" && url.path == "/"+action)
 }
 let query = URLComponents(string:snapshot.editorURL("open-agent",query:[URLQueryItem(name:"run",value:"actor & child/?")]))!
 assert(query.queryItems!.first!.value == "actor & child/?")
 assert(snapshot.editorURL("talk",schemeOverride:"vscode").hasPrefix("vscode://"))
}
assert(Snapshot(["uri_scheme":"https"]).editorURL("talk").hasPrefix("overseer-desktop://"))
assert(Snapshot().editorURL("talk").hasPrefix("overseer-desktop://"))
assert(Snapshot(["uri_scheme":"overseer-standalone-dev"]).editorURL("talk").hasPrefix("overseer-desktop://"))
assert(Snapshot(["uri_scheme":"overseer-dev-app-live"]).editorURL("talk").hasPrefix("overseer-dev-app-live://"))
print("Actual Swift menu routing: all seven hosts, four actions, exact query IDs, explicit private override and invalid/default protocol PASS")
`);
 const env={...process.env,CLANG_MODULE_CACHE_PATH:path.join(top,'modules'),SWIFT_MODULECACHE_PATH:path.join(top,'swift-modules')};
 cp.execFileSync('/usr/bin/nice',['-n','20','/usr/bin/swiftc','-swift-version','5',...flags,file,'-o',path.join(top,'routing')],{env,stdio:'inherit',timeout:120000});
 cp.execFileSync(path.join(top,'routing'),[],{env,stdio:'inherit',timeout:10000});
 // Type-check the actual controller too, including all menu callers and CLI/profile routing.
 // extension/menubar/build.js generates the design-token colours (tokens.swift) next to main.swift; only their type matters here.
 const tokens=path.join(top,'tokens.swift');fs.writeFileSync(tokens,'import AppKit\nlet tokenGreen = NSColor.labelColor\n');
 cp.execFileSync('/usr/bin/nice',['-n','20','/usr/bin/swiftc','-typecheck','-swift-version','5',...flags,path.resolve(__dirname,'../../extension/menubar/main.swift'),tokens],{env,stdio:'inherit',timeout:120000});
 assert(!source.slice(source.indexOf('    // MARK: Actions')).includes('URLComponents(string: "vscode://'));
 console.log('Actual complete native menu Swift source typecheck PASS');
}finally{fs.rmSync(top,{recursive:true,force:true});}
