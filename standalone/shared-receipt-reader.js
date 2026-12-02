// Consume the canonical release API from an explicit immutable source checkout.
// Pinning this reader is interface compatibility, NOT adoption or a qualified gate.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const API_SOURCE='d27a98be6ea55e5525b030d23176decfbf2ec2bb';
const API_SHA256='03879775fcfce5689f527288565745bbf536ab5e0c251db6d42721cdc2d40aeb';
const FUNCTIONS=['canonical','digest','sha','fingerprintFiles','artifact','validateQualification','readRef','readJson','validateInput','validateCleanup','successfulCheck'];
function load(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||fs.realpathSync(root)!==path.resolve(root))throw Error('An explicit canonical shared-source checkout is required.');
 const file=path.join(root,'scripts/release-receipt.js'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('The canonical receipt reader must be a regular source file.');
 const sha256=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 if(sha256!==API_SHA256)throw Error('The shared receipt API changed; review interface compatibility before consuming it.');
 const api=require(file);if(api.SCHEMA!==1||FUNCTIONS.some(name=>typeof api[name]!=='function'))throw Error('The canonical receipt reader has an incompatible interface.');
 // No reserve/start/finalize/qualify producer is exposed or invoked by this consumer.
 return{api:Object.freeze(Object.fromEntries(FUNCTIONS.map(name=>[name,api[name]]))),binding:{file,sha256,interfaceSource:API_SOURCE,gateAdopted:false}};
}
module.exports={load,API_SOURCE,API_SHA256};
