// Shared deterministic selection for the independent Agent grid. No launch or provider work.
(function(root) {
  const SIZE = 9;
  function query(state, options = {}) {
    const workspaces = new Map((state.workspaces || []).map(w => [w.id,w]));
    const tasks = new Map((state.tasks || []).map(t => [t.id,t]));
    const archived = new Set(state.archived || []);
    const pinned = new Set(Array.isArray(state.pinned) ? state.pinned : []);
    const byId = new Map((state.runs || []).map(r => [r.id,r]));
    const words = String(options.search || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const activity = r => Number(r.last_activity_ms || r.updated_ms || r.ended_ms || r.created_ms || 0);
    const corpus = r => [r.title,r.harness,({claude:'Claude Code',codex:'Codex','codex-app':'Codex',opencode:'OpenCode','opencode-serve':'Local model',antigravity:'Antigravity',generic:'Program'})[r.harness],r.model,r.status,workspaces.get(r.workspace_id)?.path,tasks.get(r.task_id)?.repo_root,r.parent_run_id && byId.get(r.parent_run_id)?.title,r.swarm_membership && 'Swarm',r.swarm_membership?.role,r.swarm_membership?.job_id].filter(Boolean).join(' ').toLowerCase();
    const runs = (state.runs || []).filter(r => r.id !== state.overseer?.run_id && state.oversight?.[r.id]?.role !== 'overseer' && !archived.has(r.task_id) && !tasks.get(r.task_id)?.archived_ms)
      .filter(r => (!options.status || options.status === 'all' || r.status === options.status) && words.every(word => corpus(r).includes(word)))
      .sort((a,b) => Number(pinned.has(b.id))-Number(pinned.has(a.id)) || (options.sort === 'name' ? String(a.title || '').localeCompare(String(b.title || '')) : options.sort === 'oldest' ? Number(a.created_ms || 0) - Number(b.created_ms || 0) : activity(b)-activity(a)) || String(a.id).localeCompare(String(b.id)));
    const size = Number.isSafeInteger(options.size) ? Math.min(SIZE, Math.max(1, options.size)) : SIZE;
    const pages = Math.max(1,Math.ceil(runs.length/size));
    const page = Math.min(pages-1,Math.max(0,Number.isSafeInteger(options.page)?options.page:0));
    return {runs:runs.slice(page*size,(page+1)*size),total:runs.length,page,pages,size};
  }
  if(typeof module==='object' && module.exports) module.exports={query,SIZE};
  else root.OverseerAgentGridState={query,SIZE};
})(typeof window==='object'?window:globalThis);
