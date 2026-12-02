// Preserve framework-relative links in private macOS app fixtures. Node fs.cp
// resolves link targets unless verbatimSymlinks is requested; ditto preserves
// the platform bundle layout used by actual installation and signing.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
function links(root){const found={};function walk(relative){for(const name of fs.readdirSync(path.join(root,relative))){const rel=path.join(relative,name),file=path.join(root,rel),stat=fs.lstatSync(file);if(stat.isSymbolicLink())found[rel]=fs.readlinkSync(file);else if(stat.isDirectory())walk(rel);}}walk('');return found;}
function copyApp(source,target,env){assert(path.isAbsolute(source)&&path.isAbsolute(target)&&fs.statSync(source).isDirectory()&&!fs.existsSync(target),'new exact fixture app destination required');const expected=links(source);cp.execFileSync('/usr/bin/ditto',[source,target],{env,stdio:'pipe'});assert.deepStrictEqual(links(target),expected,'private app copy must retain every original symbolic-link target');}
module.exports={copyApp,links};
