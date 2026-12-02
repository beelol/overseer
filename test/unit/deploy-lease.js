// Persistent local installer protocol, no provider or installed application.
const assert=require('assert'),net=require('net'),fs=require('fs');
const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-dlease-'));
const {prepare}=require('../../scripts/deploy-lease');
(async()=>{
 let server,connections=new Set();
 try {
  const socket=root+'/daemon.sock';let calls=[],supported=true,deny=false,disconnect=false,malformed=false;
  server=net.createServer(peer=>{connections.add(peer);peer.on('error',()=>{});peer.on('close',()=>connections.delete(peer));let buffer='';peer.on('data',data=>{buffer+=data;while(buffer.includes('\n')){let at=buffer.indexOf('\n'),request=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);calls.push(request.method);
   if(disconnect&&request.method==='daemon.deploy.prepare'){peer.destroy();continue;}
   const message=request.method==='hello'?{result:{features:{deploy_lease:supported}}}:deny&&request.method==='daemon.deploy.prepare'?{error:{code:'production_busy',message:'work is active'}}:{result:malformed?{}:{ok:true}};
   peer.write(JSON.stringify({id:request.id,...message})+'\n');
  }})});await new Promise(resolve=>server.listen(socket,resolve));
  let lease=await prepare(socket,{timeout:500});assert.equal(connections.size,1);assert.deepEqual(calls,['hello','daemon.deploy.prepare']);
  assert(Number.isInteger(lease.childFd)&&lease.childFd>=0,'only an active connected lease exposes an inheritable descriptor');assert.deepEqual(JSON.parse(JSON.stringify(lease)),{hello:{features:{deploy_lease:true}}},'socket authority must not become serialized output');
  await lease.commit();assert.throws(()=>lease.childFd,e=>e.code==='deployment_connection_lost');lease.close();assert.equal(calls.at(-1),'daemon.deploy.commit');
  lease=await prepare(socket,{timeout:500});await lease.cancel();assert.throws(()=>lease.childFd,e=>e.code==='deployment_connection_lost');lease.close();assert.equal(calls.at(-1),'daemon.deploy.cancel');
  supported=false;calls=[];await assert.rejects(prepare(socket,{timeout:500}),e=>e.code==='production_state_unavailable');assert.deepEqual(calls,['hello']);
  supported=true;deny=true;await assert.rejects(prepare(socket,{timeout:500}),e=>e.code==='production_busy'&&e.exitCode===3);
  deny=false;malformed=true;await assert.rejects(prepare(socket,{timeout:500}),e=>e.code==='production_state_unavailable');malformed=false;disconnect=true;await assert.rejects(prepare(socket,{timeout:500}),/closed/);
  console.log('PASS prepare/commit/cancel, required capability, busy refusal and lost connection');
 }finally{for(const peer of connections)peer.destroy();if(server)await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
