import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { afterEach, expect, it } from 'vitest';
import { page, FILES } from './helpers/vscode.ts';
import { repoRoot } from './helpers/fixtures.ts';
import type { PendingRequest } from '../../protocol/protocol.generated.ts';
const windows: ReturnType<typeof page>['window'][]=[];
afterEach(()=>{for(const window of windows.splice(0))window.close();});
const request=(key='active', lifecycle:PendingRequest['lifecycle']='pending'):PendingRequest=>({key,revision:4,run_id:'a',process_run_id:'a',family:'form',lifecycle,default_to_no:true,suppress_always:true,bool_compatible:false,reason_code:'ready',input:{kind:'form',fields:[{key:'field-0',label:'Synthetic secret',type:'string',required:true,secret_input:true}]},choices:[{key:'choice-0',label:'Submit',effect:'submit'},{key:'choice-1',label:'Cancel',effect:'cancel'}]});
function host() {
 const require=createRequire(import.meta.url); const Module=require('node:module') as {_load:(name:string,...rest:unknown[])=>unknown};const load=Module._load;
 Module._load=function(this:unknown,name:string,...rest:unknown[]){return name==='vscode'?{workspace:{isTrusted:true}}:load.call(this,name,...rest);};
 try{return require('../../../extension/src/run-actions.js') as {handleRunMessage(env:unknown,id:string,message:unknown,reply:(m:unknown)=>void):Promise<boolean>};}finally{Module._load=load;}
}
function view(items:PendingRequest[]) {
 const p=page();windows.push(p.window);const root=p.document.createElement('div');p.document.body.append(root); const posted:unknown[]=[];const jobs:Promise<unknown>[]=[];const errors:string[]=[];const calls:unknown[]=[];
 const actual=host(); let current=items;const client={connected:false,request:async(method:string,params:unknown)=>{calls.push({method,params});return method==='run.requests'?{requests:current}:{delivery:'written',lifecycle:'answered_awaiting_native'};}};
 const model={run:()=>({id:'a',pending_requests:current}),scheduleRefresh(){}};
 interface Conversation {setRun(m:unknown):void;add(event:unknown):void;nativeStatus?(m:unknown):void;dispose():void;}
 const Constructor=(p.window as unknown as {OverseerConversation:new(root:HTMLElement,opts:unknown)=>Conversation}).OverseerConversation;
 const conv=new Constructor(root,{post:(m:unknown)=>{posted.push(JSON.parse(JSON.stringify(m)));jobs.push(actual.handleRunMessage({client,model},'a',m,reply=>conv.nativeStatus?.(reply)).catch((e:Error)=>errors.push(e.message)));}});
 const set=(requests:PendingRequest[])=>{current=requests;conv.setRun({run:{id:'a',status:'waiting_for_user',pending_requests:requests},children:[],trusted:true});};set(items);
 const card=(key='active')=>{const c=root.querySelector<HTMLElement>(`[data-native-request="${key}"]`);expect(c).not.toBeNull();return c!;};
 const input=()=>{const i=card().querySelector<HTMLInputElement>('[data-native-field]');expect(i).not.toBeNull();return i!;};
 const submit=()=>{const b=card().querySelector<HTMLButtonElement>('[data-native-choice="choice-0"]');expect(b).not.toBeNull();b!.click();};
 const fill=(value:string)=>{const i=input();i.value=value;i.dispatchEvent(new p.window.Event('input',{bubbles:true}));return i;};
 const flush=async()=>{while(jobs.length)await Promise.all(jobs.splice(0));};
 return {...p,root,conv,posted,errors,calls,client,set,card,input,submit,fill,flush};
}
it('actual host rejection reaches card recovery; cached snapshot cannot unlock or resend private answer',async()=>{
 const item=request();const v=view([item]);const old=v.fill('SYNTHETIC_PRIVATE_ONCE');v.submit();await v.flush();expect(v.calls).toEqual([]);expect(v.errors).toHaveLength(1);expect(old.value).toBe('');
 v.set([item]);expect(v.card().querySelector<HTMLButtonElement>('[data-native-choice]')!.disabled).toBe(true);
 const refresh=v.card().querySelector<HTMLButtonElement>('[data-native-refresh]');expect(refresh,'explicit authoritative recovery route').not.toBeNull();v.client.connected=true;refresh!.click();await v.flush();
 expect(v.calls).toEqual([{method:'run.requests',params:{run_id:'a'}}]);expect(v.input().value).toBe('');expect(v.posted).toHaveLength(2);expect(v.posted[1]).toEqual({type:'nativeRefresh',request_key:'active',revision:4});
 expect(v.card().querySelector<HTMLButtonElement>('[data-native-choice]')!.disabled).toBe(false);expect(v.root.outerHTML).not.toContain('SYNTHETIC_PRIVATE_ONCE');
});
it('current empty snapshot then real history replay never resurrects actionable obsolete request',()=>{
 const v=view([]);v.conv.add({seq:11,run_id:'a',kind:'pending_request',payload:request('obsolete')});
 expect(v.root.querySelectorAll('[data-native-request="obsolete"] button[data-native-choice]:not(:disabled)')).toHaveLength(0);
});
it('terminal retention is bounded without evicting any live current request',()=>{
 const live=Array.from({length:5},(_,n)=>request(`live-${n}`));const v=view(live);
 for(let n=0;n<96;n++)v.conv.add({seq:n+1,run_id:'a',kind:'pending_request_changed',payload:request(`old-${n}`,'native_resolved')});
 expect(v.root.querySelectorAll('[data-native-request]').length).toBeLessThanOrEqual(69);
 for(const item of live)expect(v.root.querySelector(`[data-native-request="${item.key}"] button:not(:disabled)`)).not.toBeNull();
});
it('actual shared grid surface forwards typed native choices without a duplicate legacy bar',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ovs-grid-native-'));fs.writeFileSync(path.join(directory,'fake.html'),'<html><body></body></html>');
 const dom=new JSDOM('<html><body><main></main></body></html>',{runScripts:'dangerously',resources:'usable',url:pathToFileURL(path.join(directory,'host.html')).href});
 const w=dom.window;const posted:unknown[]=[];let grid:{open():void;close():void;surface(m:unknown):void}|undefined;
 try {
  for(const file of [...FILES,'agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(repoRoot,'extension/media',file),'utf8'));
  (w as unknown as {crossOriginIsolated:boolean}).crossOriginIsolated=false;
  const run={id:'a',title:'Synthetic grid agent',status:'waiting_for_user',harness:'codex-app',created_ms:1,attention:{kind:'permission',typed_native:true,request_id:'active',revision:4,tool:'native',input:{}},pending_requests:[request()]};
  const state={runs:[run],tasks:[],workspaces:[],trusted:true};
  const Grid=(w as unknown as {OverseerAgentGrid:{create(root:Element,opts:unknown):NonNullable<typeof grid>}}).OverseerAgentGrid;
  grid=Grid.create(w.document.querySelector('main')!,{post:(m:unknown)=>posted.push(JSON.parse(JSON.stringify(m))),open(){},getState:()=>state});grid.open();
  const frame=w.document.querySelector<HTMLIFrameElement>('iframe.agent-surface')!;
  // jsdom omits MessageEvent.source for postMessage; provide the browser's
  // source identity while executing the actual surface bridge and grid handler.
  w.postMessage=((data:unknown)=>w.dispatchEvent(new w.MessageEvent('message',{data,source:frame.contentWindow}))) as typeof w.postMessage;
  const require=createRequire(import.meta.url);const {SurfacePanel}=require('../../../extension/src/agent-surface-panel.js');
  const panel=new SurfacePanel({visible:true,webview:{html:"script-src 'nonce-fixture'",postMessage:(m:unknown)=>{grid!.surface(m);return Promise.resolve(true);}}},'a');
  const scripts=FILES.map(file=>fs.readFileSync(path.join(repoRoot,'extension/media',file),'utf8').replace(/<\/script/gi,'<\\/script')).join('\n');
  panel.webview.html=`<html><head><meta content="script-src 'nonce-fixture'"><title>Agent</title></head><body data-fixture="native"><main id="conversation"></main><script nonce="fixture">${scripts}\nconst api=acquireVsCodeApi();const conversation=new OverseerConversation(document.getElementById('conversation'),{post:m=>api.postMessage(m)});conversation.setRun(${JSON.stringify({run,children:[],trusted:true})});</script></body></html>`;
  let cancel:HTMLButtonElement|null=null;const until=Date.now()+2000;
  while(Date.now()<until&&!cancel){await new Promise(resolve=>setTimeout(resolve,10));cancel=frame.contentDocument?.querySelector<HTMLButtonElement>('[data-native-choice="choice-1"]')||null;}
  expect(cancel).not.toBeNull();expect(w.document.querySelectorAll('.tile-perm [data-permission]')).toHaveLength(0);cancel!.click();
  expect(posted).toContainEqual({type:'agentSurfaceAction',runId:'a',key:panel.key,message:{type:'nativeAnswer',request_key:'active',revision:4,answer:{kind:'choice',choice_key:'choice-1'}}});
  panel.dispose();
 } finally {grid?.close();w.close();fs.rmSync(directory,{recursive:true,force:true});}
});

it('refresh is one read and delayed old response cannot unlock a changed generation',async()=>{
 const v=view([request()]);v.fill('SYNTHETIC_PRIVATE_ONCE');v.submit();await v.flush();
 const refresh=v.card().querySelector<HTMLButtonElement>('[data-native-refresh]')!;refresh.click();refresh.click();
 expect(v.posted.filter((m:unknown)=>(m as {type:string}).type==='nativeRefresh')).toHaveLength(1);
 v.set([{...request(),revision:5,lifecycle:'claimed'}]);await v.flush();
 v.conv.nativeStatus!({type:'nativeRequestRefresh',run_id:'a',request_key:'active',revision:4,request:request()});
 expect(v.card().querySelector<HTMLButtonElement>('[data-native-choice]')!.disabled).toBe(true);
 expect(v.card().textContent).toContain('being checked');
});
it('failed explicit authoritative read offers retry without unlocking or retaining secret',async()=>{
 const v=view([request()]);v.fill('SYNTHETIC_PRIVATE_ONCE');v.submit();await v.flush();
 v.card().querySelector<HTMLButtonElement>('[data-native-refresh]')!.click();await v.flush();
 const refresh=v.card().querySelector<HTMLButtonElement>('[data-native-refresh]')!;expect(refresh.disabled).toBe(false);
 expect(v.card().querySelector<HTMLButtonElement>('[data-native-choice]')!.disabled).toBe(true);
 expect(v.calls).toEqual([]);expect(v.root.outerHTML).not.toContain('SYNTHETIC_PRIVATE_ONCE');
});
it('authoritative read cannot regress a same-revision claim received while the read is held',async()=>{
 const v=view([request()]);v.fill('SYNTHETIC_PRIVATE_ONCE');v.submit();await v.flush();
 v.card().querySelector<HTMLButtonElement>('[data-native-refresh]')!.click();
 v.conv.add({seq:20,run_id:'a',kind:'pending_request_changed',payload:{...request(),lifecycle:'claimed'}});
 v.conv.nativeStatus!({type:'nativeRequestRefresh',run_id:'a',request_key:'active',revision:4,request:request()});await v.flush();
 expect(v.card().querySelector<HTMLButtonElement>('[data-native-choice]')!.disabled).toBe(true);expect(v.card().textContent).toContain('being checked');
});
