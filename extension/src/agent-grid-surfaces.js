// Visible-page lifetime for the actual Agent component. No hidden native panels or copied chat UI.
const vscode = require('vscode');
const { Review } = require('./review');
const { SurfacePanel } = require('./agent-surface-panel');
const { OutputPanels } = require('./output-panel');
const Plain = require('../media/plain-words.js');
const agentViews = new Set(['audit', 'follow', 'diffs', 'chat']);
class AgentGridSurfaces {
  constructor(context,client,model,outputs,log) {
    this.entries=new Map();this.queue=[];this.activeMounts=0;this.model=model;this.outputs=outputs;
    this.client = client;
    this.connectionGeneration = 0;
    this.onConnected = () => {
      this.connectionGeneration++;
      this.recoverInterrupted();
    };
    client.on?.('connected', this.onConnected);
    // The renderer can take seconds to report an empty page after a bulk archive.
    // Release sessions and their feeds as soon as the model confirms the archive.
    this.archiveListener = model.onDidChange?.(() => {
      const before = this.entries.size;
      for (const id of this.entries.keys()) if (this.archived(this.model.run(id))) this.release(id);
      if (this.entries.size !== before) this.publishResources();
    });
    const scoped=Object.create(context);
    Object.defineProperty(scoped,'overseerRootContext',{value:context});
    Object.defineProperty(scoped,'workspaceState',{value:{get:(key,fallback)=>context.workspaceState.get('overseer.grid.'+key,fallback),update:(key,value)=>context.workspaceState.update('overseer.grid.'+key,value)}});
    this.context=scoped;this.modes=new Map(Object.entries(scoped.workspaceState.get('modes',{})));
    this.chatStates=new Map(Object.entries(scoped.workspaceState.get('overseer.agentChat',{})));
    this.review=new Review(scoped,client,model,log,{embedded:true});
    this.review.chatChannel=(id,post)=>outputs.bindEmbedded(id,post);
    this.review.chatState=id=>this.chatStates.get(id);
    this.review.rememberChat=(id,state)=>OutputPanels.prototype.rememberChat.call(this,id,state);
    this.review.head={modeFor:id=>this.modes.get(id)||'audit',setMode:async(id,mode)=>{
      if(!agentViews.has(mode)||!this.entries.has(id))return;
      this.modes.set(id,mode);await scoped.workspaceState.update('modes',Object.fromEntries(this.modes));
      const found=this.review.manager.panelFor(id);if(found)this.review.manager.postOverseer(found.session);
      if(mode==='follow')await this.review.followInit(id);
    },defaultTarget:async id=>{
      const found=this.review.manager.panelFor(id);if(!found)return undefined;
      const snapshot=found.session.display||await found.session.ready();
      const first=snapshot.entries.find(e=>e.status!==6 && !e.problem);
      if(first)return{path:first.relPath,line:1,attribution:'its first changed file'};
      const files=await vscode.workspace.fs.readDirectory(found.session.repo.rootUri);
      const file=files.find(([name,type])=>type===vscode.FileType.File&&/^readme(?:\.|$)/i.test(name))||files.find(([,type])=>type===vscode.FileType.File);
      return file?{path:file[0],line:1,attribution:'no edits yet'}:undefined;
    }};
  }
  resources() { return { entries:this.entries.size, sessions:this.review.manager.sessions.size, auditFeeds:this.review.manager.activities?.size||0, activeMounts:this.activeMounts, queued:this.queue.filter(entry=>this.entries.get(entry.id)===entry).length, ready:[...this.entries.values()].filter(entry=>entry.panel.loaded).length, failed:[...this.entries.values()].filter(entry=>entry.failed).length }; }
  publishResources() {
    // VS Code's webview getter itself throws after disposal, before a Promise can catch it.
    try { Promise.resolve(this.last?.parent?.webview?.postMessage({type:'agentSurfaceResources',value:this.resources()})).catch(()=>{}); } catch {}
  }
  archived(run) {
    return !!run?.task_id && !!this.model.task?.(run.task_id)?.archived_ms;
  }
  release(id) {
    const entry=this.entries.get(id);if(!entry)return;
    this.entries.delete(id);entry.panel.dispose();
    this.review.manager.releaseSession(id);
  }
  hide(){for(const id of [...this.entries.keys()])this.release(id);this.publishResources();}
  async show(parent,ids,states={},mounts={}) {
    if(!parent || !parent.visible){this.hide();return;}
    this.last = { parent, ids, states, mounts };
    const allowed = [...new Set(Array.isArray(ids) ? ids : [])].filter(id => {
      const run = typeof id === 'string' && this.model.run(id);
      return run && !this.archived(run) && !this.model.hidden?.has(run.task_id)
        && this.model.state.oversight?.[id]?.role !== 'overseer' && id !== this.model.state.overseer?.run_id;
    }).slice(0, 9);
    // A run is reusable only while its original iframe is still present.
    for(const [id,entry] of this.entries) {
      if(!allowed.includes(id)||entry.parent!==parent||entry.mountId!==mounts[id])this.release(id);
    }
    for(const id of allowed) {
      if(this.entries.has(id)) {
        const found=this.review.manager.panelFor(id),run=this.model.run(id);
        if(found&&run){Object.assign(found.session.overseer,{runTitle:run.title,harness:run.harness});this.review.manager.postOverseer(found.session);}
        continue;
      }
      const saved = states?.[id];
      const choice = saved?.gridView;
      if (saved?.runId === id && agentViews.has(choice?.mode) && Number.isSafeInteger(choice.at) &&
          choice.at > (this.review.viewAt.get(id) || 0)) {
        this.review.viewAt.set(id, choice.at);
        this.modes.set(id, choice.mode);
        Promise.resolve(this.context.workspaceState.update('modes', Object.fromEntries(this.modes))).catch(() => {});
      }
      const mountId=mounts[id];
      const panel=new SurfacePanel(parent,id,()=>saved||{},mountId),entry={panel,parent,id,mountId,presentation:saved?.followPresentation};
      entry.done=new Promise(resolve=>{entry.finish=resolve;});this.entries.set(id,entry);this.queue.push(entry);
    }
    this.pump();this.publishResources();
    await Promise.all(allowed.map(id=>this.entries.get(id)?.done));
  }
  pump() {
    while(this.activeMounts<2 && this.queue.length) {
      const entry=this.queue.shift(),{id,panel,parent,presentation}=entry;
      if(this.entries.get(id)!==entry || panel.disposed){entry.finish();continue;}
      const generation = this.connectionGeneration;
      this.activeMounts++;this.publishResources();
      (async()=>{
        try {
          await this.review.open(id,{panel,presentation});
          if(panel.disposed)return;
          let timer;
          try { await Promise.race([panel.ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Agent view did not finish loading. Retry to reopen it.')),20000);timer.unref?.();})]); }
          finally { clearTimeout(timer); }
        } catch (error) {
          entry.failed = true;
          entry.interrupted = error.code === 'DAEMON_DISCONNECTED';
          if (this.entries.get(id) !== entry) return;
          if (entry.interrupted && this.connectionGeneration !== generation) {
            this.recoverInterrupted();
          } else {
            // Plain words only: our own sentence (a missing folder, say), else that it could not be shown.
            // A deleted folder does not come back on Retry: the tile offers Remove agent instead.
            await panel.post('agentSurfaceError', { message: Plain.failure(error, 'This agent could not be shown. Retry to open it again.'), plain: true, ...(error.folderMissing ? { folderDeleted: true } : {}) });
          }
        }
        finally {this.activeMounts--;entry.finish();this.publishResources();this.pump();}
      })();
    }
  }
  recoverInterrupted() {
    const last = this.last;
    if (!last?.parent.visible || !this.client.connected) return;
    const interrupted = [...this.entries.values()].filter(entry => entry.interrupted && entry.parent === last.parent);
    if (!interrupted.length) return;
    for (const entry of interrupted) this.release(entry.id);
    this.show(last.parent, last.ids, last.states, last.mounts).catch(() => {});
  }
  async retry(value) {
    const entry=this.entries.get(value?.runId),last=this.last;
    if (!entry?.failed || entry.panel.key !== value.key || !last?.parent.visible) return;
    this.release(value.runId); await this.show(last.parent,last.ids,last.states,last.mounts);
  }
  async receive(value){const entry=this.entries.get(value?.runId);if(entry)await entry.panel.receive(value);this.publishResources();}
  dispose(){this.archiveListener?.dispose();this.client.off?.('connected', this.onConnected);this.hide();}
}
module.exports={AgentGridSurfaces};
