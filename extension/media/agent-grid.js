// Independent grid of the actual Agent surface. Only the visible page owns frames and host sessions.
(function(){
 const ui=window.OverseerUI, el=ui.el;
 function create(host,{post,open,getState,loadQuery=()=>({}),saveQuery=()=>{},loadStates=()=>({}),saveStates=()=>{}}){
  let resources={}, voiceTargets=new Set();
  let visible=false, query={sort:'recent',status:'all',search:'',page:0,...loadQuery()}, states=loadStates(), selection;
  const tiles=new Map();
  const head=el('header','grid-head agent-grid-head');head.setAttribute('aria-label','Agent grid');
  const title=el('strong','grid-head-title','Agent grid');
  const search=el('input','agent-grid-search');search.type='search';search.placeholder='Filter agents';search.setAttribute('aria-label','Filter agents');search.value=query.search;
  const status=el('select');status.setAttribute('aria-label','Agent status');
  for(const [value,label] of [['all','All statuses'],['running','Working'],['waiting_for_user','Needs you'],['completed','Completed'],['failed','Failed'],['interrupted','Stopped'],['queued','Queued'],['starting','Starting'],['waiting_for_connection','Reconnecting'],['waiting_for_memory','Waiting for memory']]){const option=el('option',null,label);option.value=value;status.append(option);}status.value=query.status;
  const sort=el('select');sort.setAttribute('aria-label','Sort agents');
  for(const [value,label] of [['recent','Recent activity'],['oldest','Oldest first'],['name','Name']]){const option=el('option',null,label);option.value=value;sort.append(option);}sort.value=query.sort;
  const count=el('label','agent-grid-count');
  const countLabel=el('span',null,'Tiles');
  const countValue=el('output');
  const capacity=el('input');
  capacity.type='range';
  capacity.min='1';
  capacity.max=String(window.OverseerAgentGridState.SIZE);
  capacity.step='1';
  capacity.id='grid-tile-count';
  capacity.setAttribute('aria-label','Visible agent tile count');
  query.size=window.OverseerAgentGridState.query({},query).size;
  capacity.value=String(query.size);
  countValue.value=capacity.value;
  countValue.setAttribute('for',capacity.id);
  count.append(countLabel,capacity,countValue);
  head.append(ui.icon('layout','sm'),title,search,status,sort,count);
  const board=el('div','agent-grid-board');board.setAttribute('aria-label','Agent views');
  const empty=el('section','empty-state');empty.hidden=true;
  const emptyText=el('p');const start=el('button','btn primary sm','New agent');start.dataset.action='new-agent-grid';start.addEventListener('click',()=>post({type:'focusComposer'}));
  const clear=el('button','btn sm','Clear filters');clear.id='grid-clear-filters';clear.addEventListener('click',()=>{query={...query,search:'',status:'all',page:0};search.value='';status.value='all';render();});
  empty.append(ui.icon('layout'),emptyText,start,clear);
  const foot=el('footer','agent-grid-pager');foot.setAttribute('aria-label','Agent grid pages');
  const previous=el('button','btn sm','Previous');previous.id='grid-previous';const label=el('span');label.id='grid-page';label.setAttribute('role','status');const next=el('button','btn sm','Next');next.id='grid-next';
  previous.addEventListener('click',()=>{query.page--;render();});next.addEventListener('click',()=>{query.page++;render();});foot.append(previous,label,next);host.append(head,board,empty,foot);
  let filterTimer;
  search.addEventListener('input',()=>{clearTimeout(filterTimer);filterTimer=setTimeout(()=>{query.search=search.value;query.page=0;render();},120);});
  for(const control of [status,sort])control.addEventListener('change',()=>{query.status=status.value;query.sort=sort.value;query.page=0;render();});
  // A drag emits several sizes. Anchor them all to the same first visible agent.
  let dragOffset;
  capacity.addEventListener('pointerdown',()=>{dragOffset=query.page*query.size;});
  for(const event of ['change','pointerup','pointercancel','blur']){
   capacity.addEventListener(event,()=>{dragOffset=undefined;});
  }
  capacity.addEventListener('input',()=>{
   const offset=dragOffset ?? query.page*query.size;
   query.size=Number(capacity.value);
   query.page=Math.floor(offset/query.size);
   countValue.value=capacity.value;
   render();
  });
  function retain(id,tile) {
   try { tile.frame.contentWindow.dispatchEvent(new Event('pagehide')); const state=tile.frame.contentWindow.__overseerSurfaceState?.(); if(state)states={...states,[id]:state}; } catch {}
   saveStates(states);
  }
  function subscribe(){
   const runIds=visible?selection?.runs.map(r=>r.id)||[]:[];
   const mounts=Object.fromEntries(runIds.map(id=>[id,tiles.get(id).mountId]));
   post({type:'agentSurfaces',runIds,mounts,states});
  }
  function make(run){
   const tile=el('section','agent-grid-tile');tile.dataset.run=run.id;tile.setAttribute('aria-label',run.title||'Agent');tile.setAttribute('aria-busy','true');
   const head=el('header','agent-grid-tile-head');const name=el('strong','ellipsis');const detail=el('span','ellipsis agent-grid-detail');
   const expand=ui.iconButton('open-preview','Open agent',{cls:'sm agent-grid-expand'});expand.setAttribute('aria-label',`Open agent ${run.title||run.id}`);expand.addEventListener('click',()=>open(run.id));
   expand.addEventListener('keydown',event=>{
    const ids=selection?.runs.map(item=>item.id)||[],index=ids.indexOf(run.id);
    const columns=Math.min(Number(board.style.getPropertyValue('--agent-grid-columns'))||3,window.matchMedia?.('(max-width: 480px)')?.matches?1:window.matchMedia?.('(max-width: 680px)')?.matches?2:3);
    const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key];
    const next=event.key==='Home'?0:event.key==='End'?ids.length-1:delta===undefined?undefined:index+delta;
    if(next===undefined)return;
    event.preventDefault();if(next>=0&&next<ids.length)tiles.get(ids[next])?.expand.focus();
   });
   const pin=ui.iconButton('pin','Pin to Grid',{cls:'sm agent-grid-pin'});
   pin.addEventListener('click',()=>post({type:'pin',runId:run.id,on:!(getState()?.pinned||[]).includes(run.id)}));
   const mark=el('span','agent-grid-harness');mark.append(ui.harnessMark(run.harness));const voice=el('span','tile-voice');voice.append(ui.icon('mic','sm'));voice.title='Open voice request';voice.setAttribute('aria-label','Open voice request');voice.hidden=!voiceTargets.has(run.id);head.append(mark,name,voice,detail,expand,pin);
   const frame=document.createElement('iframe');frame.className='agent-surface';frame.title=`Agent: ${run.title||'Agent'}`;frame.setAttribute('sandbox','allow-scripts allow-same-origin');const retry=el('button','btn sm','Retry');retry.hidden=true;retry.addEventListener('click',()=>{retry.hidden=true;frame.hidden=false;post({type:'agentSurfaceRetry',runId:run.id,key:tiles.get(run.id)?.key});});const remove=el('button','btn sm remove-agent');remove.hidden=true;remove.addEventListener('click',()=>post({type:'removeAgent',runId:run.id}));tile.append(head,frame,retry,remove);board.append(tile);
   // The same run can come back in a new iframe before the host sees it leave.
   const mountId=crypto.getRandomValues(new Uint32Array(4)).join('-');
   return {tile,mountId,name,detail,mark,voice,harness:run.harness,expand,pin,frame,retry,remove,key:undefined,ready:false,pending:[]};
  }
  function render(){
   if(!visible)return;
   const state=getState();
   // Preserve saved pagination until a real roster arrives, including across cold reload.
   if(!state){previous.disabled=true;next.disabled=true;return;}
   selection=window.OverseerAgentGridState.query(state,query);query.page=selection.page;saveQuery(query);
   const ids=new Set(selection.runs.map(r=>r.id));
   for(const [id,tile]of tiles)if(!ids.has(id)){retain(id,tile);tile.frame.remove();tile.tile.remove();tiles.delete(id);}
   selection.runs.forEach((run,i)=>{let tile=tiles.get(run.id);if(!tile){tile=make(run);tiles.set(run.id,tile);}tile.tile.style.order=String(i);tile.name.textContent=run.title||'Agent';tile.name.title=tile.name.textContent;tile.frame.title=`Agent: ${tile.name.textContent}`;
    if(tile.harness!==run.harness){tile.mark.replaceChildren(ui.harnessMark(run.harness));tile.harness=run.harness;}
    const pinned=(state.pinned||[]).includes(run.id);tile.pin.setAttribute('aria-pressed',String(pinned));tile.pin.setAttribute('aria-label',`Pin to Grid: ${tile.name.textContent}`);tile.pin.title=pinned?'Unpin from Grid':'Pin to Grid';
    const ws=(state.workspaces||[]).find(w=>w.id===run.workspace_id),parent=run.parent_run_id&&(state.runs||[]).find(r=>r.id===run.parent_run_id);
    const oversight = state.oversight?.[run.id];
    if(tile.problem){tile.detail.textContent=tile.problem;tile.detail.title=tile.problem;return;}
    tile.detail.textContent=[oversight?.held && "Held", oversight?.watched && "Watched", oversight?.watching?.length && "Watching", ({codex:'Codex','codex-app':'Codex',claude:'Claude Code',opencode:'OpenCode','opencode-serve':'Local model',generic:'Program'})[run.harness]||run.harness,ui.statusText(run.status),ws?.path?.split('/').filter(Boolean).pop(),parent&&`↳ ${parent.title}`,run.swarm_membership&&`Swarm ${run.swarm_membership.role}${run.swarm_membership.job_id?' · '+run.swarm_membership.job_id:''}`].filter(Boolean).join(' · ');tile.detail.title=tile.detail.textContent;
   });
   board.dataset.count=String(ids.size);board.style.setProperty('--agent-grid-columns',String(ids.size<=1?1:ids.size<=4?2:3));
   board.hidden=!ids.size;empty.hidden=!!ids.size;
   const filtered=!!query.search||query.status!=='all';emptyText.textContent=filtered?'No agents match these filters':'No agents yet';clear.hidden=!filtered;start.hidden=filtered;
   previous.disabled=query.page===0;next.disabled=query.page>=selection.pages-1;
   label.textContent=`Page ${query.page+1} of ${selection.pages} · ${selection.total} agents`;subscribe();
  }
  function deliver(tile,message){if(tile.ready)tile.frame.contentWindow?.postMessage({key:tile.key,message},'*');else tile.pending.push(message);}
  function surface(message){
   const tile=tiles.get(message.runId);if(!tile||!visible)return;
   if(message.mountId!==undefined&&message.mountId!==tile.mountId)return;
   if(message.type==='agentSurfaceHTML'){tile.problem=undefined;delete tile.tile.dataset.problem;tile.retry.hidden=true;tile.remove.hidden=true;tile.frame.hidden=false;tile.key=message.key;tile.ready=false;tile.pending=[];
    // Match VS Code's own webview loader: srcdoc clients have no resource-routing id.
    const url=new URL('./fake.html',location.href);url.search=new URLSearchParams({id:new URL(location.href).searchParams.get('id')||''});
    if(crossOriginIsolated)url.searchParams.set('vscode-coi','3');
    const key=tile.key;
    tile.frame.onload=()=>{if(tile.frame.contentWindow.location.href!==url.href)return;tile.frame.onload=null;setTimeout(()=>{if(tiles.get(message.runId)!==tile||tile.key!==key)return;const doc=tile.frame.contentDocument;doc.open();doc.write(message.html);doc.close();},0);};
    tile.frame.src=url.href;}
   else if(message.key===tile.key&&message.type==='agentSurfaceData')deliver(tile,message.message);
   else if(message.type==='agentSurfaceError'){tile.key=message.key;tile.retry.hidden=!!message.folderDeleted;tile.remove.hidden=!message.folderDeleted;if(message.folderDeleted)tile.remove.textContent=window.OverseerPlain.FOLDER_DELETED.remove;tile.frame.hidden=true;tile.tile.setAttribute('aria-busy','false');tile.tile.dataset.problem=message.plain?'plain':'error';tile.problem=message.plain?message.message:`Agent unavailable: ${message.message}`;tile.detail.textContent=tile.problem;tile.detail.title=tile.problem;}
  }
  window.addEventListener('message',event=>{
   const data=event.data;if(!data?.agentSurface)return;
   const tile=tiles.get(data.agentSurface);if(!visible||!tile||event.source!==tile.frame.contentWindow||data.key!==tile.key)return;
   if(data.frameReady){tile.ready=true;tile.tile.setAttribute('aria-busy','false');for(const message of tile.pending)deliver(tile,message);tile.pending=[];return;}
   if(data.state&&typeof data.state==='object'){states={...states,[data.agentSurface]:data.state};saveStates(states);}
   if(data.message)post({type:'agentSurfaceAction',runId:data.agentSurface,key:tile.key,message:data.message});
  });
  window.addEventListener('pagehide',()=>{for(const [id,tile] of tiles)retain(id,tile);});
  return {open(){visible=true;render();},close(){visible=false;for(const [id,tile] of tiles){retain(id,tile);tile.tile.remove();}tiles.clear();subscribe();},onState(){render();},surface,
   resources:()=>resources,resource:value=>{resources=value;},tracked:()=>undefined,reset(){query={sort:'recent',status:'all',search:'',page:0,size:window.OverseerAgentGridState.SIZE};capacity.value=capacity.max;countValue.value=capacity.value;search.value='';status.value='all';sort.value='recent';render();},place(){},setTracked(){},run(){},history(){},events(){},nativeStatus(){},voiceTargets(ids){voiceTargets=new Set(ids);for(const [id,tile] of tiles)tile.voice.hidden=!voiceTargets.has(id);}};
 }
 window.OverseerAgentGrid={create};
})();
