const path=require('path');
function argumentsFor(profile,extensions){
 if(typeof profile!=='string'||!path.isAbsolute(profile)||typeof extensions!=='string'||!path.isAbsolute(extensions))throw Error('Updated app requires explicit absolute profile and extension paths.');
 return[`--user-data-dir=${profile}`,`--shared-data-dir=${path.join(profile,'shared-data')}`,`--extensions-dir=${extensions}`];
}
module.exports={argumentsFor};
