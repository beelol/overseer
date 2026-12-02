'use strict';
const net=require('net');
function failure(code,message){return Object.assign(new Error(message),{code,...(code==='production_busy'?{exitCode:3}:code==='deployment_in_progress'?{exitCode:4}:{})});}
async function prepare(socket,{timeout=10000}={}) {
 const stream=net.createConnection(socket);let buffer='',id=0,closed=false;const pending=new Map();
 function fail(error){closed=true;for(const waiter of pending.values()){clearTimeout(waiter.timer);waiter.reject(error);}pending.clear();stream.destroy();}
 stream.setEncoding('utf8');stream.on('error',fail);stream.on('close',()=>fail(failure('deployment_connection_lost','Deployment connection closed')));
 stream.on('data',data=>{buffer+=data;if(buffer.length>1024*1024)return fail(Error('Deployment reply too large'));while(buffer.includes('\n')){const at=buffer.indexOf('\n');let reply;try{reply=JSON.parse(buffer.slice(0,at));}catch(error){return fail(error);}buffer=buffer.slice(at+1);const waiter=pending.get(reply.id);if(!waiter)continue;pending.delete(reply.id);clearTimeout(waiter.timer);if(reply.error)waiter.reject(failure(reply.error.code,reply.error.message));else waiter.resolve(reply.result);}});
 function call(method){return new Promise((resolve,reject)=>{if(closed)return reject(failure('deployment_connection_lost','Deployment connection closed'));const key=++id;const timer=setTimeout(()=>fail(failure('deployment_connection_lost',method+': no answer')),timeout);pending.set(key,{resolve,reject,timer});stream.write(JSON.stringify({id:key,method,params:{}})+'\n');});}
 try {
  const hello=await call('hello');
  if(hello?.features?.deploy_lease!==true){stream.destroy();throw failure('production_state_unavailable','The production daemon offers no deploy lease');}
  async function checked(method) {
    const result=await call(method);
    if(result?.ok!==true)throw failure('production_state_unavailable','Invalid deployment lease response');
    return result;
  }
  await checked('daemon.deploy.prepare');
  let active=true;
  const finish=method=>{active=false;return checked(method);};
  const lease={hello,commit:()=>finish('daemon.deploy.commit'),cancel:()=>finish('daemon.deploy.cancel'),close:()=>{active=false;stream.destroy();}};
  // A synchronous atomic-exchange child inherits this descriptor, retaining the
  // same daemon admission lease even if its updater parent is terminated.
  Object.defineProperty(lease,'childFd',{get(){const fd=stream._handle?.fd;if(!active||closed||stream.destroyed||!Number.isInteger(fd)||fd<0)throw failure('deployment_connection_lost','No live deployment descriptor');return fd;}});
  return lease;
 }catch(error){stream.destroy();throw error;}
}
module.exports={prepare};
