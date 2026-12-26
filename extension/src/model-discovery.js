// Model catalogs are metadata, never prompts. Keep account configuration in the host.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const valid = v => typeof v === 'string' && v.length <= 256 && /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/.test(v);
/**
 * An Antigravity account's models, as agy offered them to the account check's no-turn session
 * (the daemon's `antigravity.catalog`): its `model` option's values, each with agy's name. The
 * thought levels agy offers belong to the model that was current then; for another model they are
 * not reported, so it lists none.
 */
function antigravityModels(catalog) {
  if (!catalog || !Array.isArray(catalog.models)) throw Error('Antigravity has not reported its models yet');
  const efforts = (Array.isArray(catalog.efforts) ? catalog.efforts : []).map(e => e && e.id);
  return normalize(catalog.models.map(m => ({ model: m.id, displayName: m.name, ...(m.id === catalog.model ? { efforts } : {}) })));
}

function normalize(raw) {
  const seen = new Set();
  return (Array.isArray(raw) ? raw : []).slice(0, 2048).flatMap(m => {
    const value = m.model ?? m.value ?? m.id;
    if (!valid(value) || m.hidden || seen.has(value)) return [];
    seen.add(value);
    // A model's efforts as its harness reports them (the daemon's Codex catalogue: `efforts`).
    const efforts = Array.isArray(m.efforts) ? m.efforts.filter(e => typeof e === 'string' && /^[a-z]{1,16}$/.test(e)).slice(0, 16) : [];
    return [{ id: value === 'default' ? '' : value, label: typeof m.displayName === 'string' ? m.displayName.slice(0, 120) : value,
      resolved: valid(m.resolvedModel) ? m.resolvedModel : undefined, isDefault: value === 'default' || m.isDefault === true || m.is_default === true,
      ...(efforts.length ? { efforts } : {}), ...(efforts.includes(m.default_effort) ? { defaultEffort: m.default_effort } : {}) }];
  }).sort((a,b) => Number(b.isDefault) - Number(a.isDefault));
}
// opts.cwd: run there (a worktree, for its own commands) and keep it; opts.pick(response) chooses
// what the `initialize` answer gives back (the models by default).
function readCLI(program, harness, extraEnv = {}, timeout = 10000, opts = {}) {
  const own = !opts.cwd, cwd = opts.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-models-'));
  const pick = opts.pick || (response => Array.isArray(response?.models) ? response.models : undefined);
  const allowed = ['HOME','USER','LOGNAME','SHELL','PATH','LANG','LC_ALL','LC_CTYPE','TMPDIR',
    'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME','XDG_RUNTIME_DIR'];
  const env = { ...Object.fromEntries(allowed.filter(k => process.env[k] !== undefined).map(k => [k,process.env[k]])),
    ...extraEnv, OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) delete env[key];
  const args = harness === 'claude' ? ['--print','--input-format','stream-json','--output-format','stream-json','--verbose',
    '--no-session-persistence','--settings','{"disableAllHooks":true}','--strict-mcp-config','--mcp-config','{"mcpServers":{}}'] : ['models'];
  return new Promise((resolve,reject) => {
    let child, timer, done = false, text = '', bytes = 0;
    const finish = (error, models) => {
      if (done) return; done = true; clearTimeout(timer);
      if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
      // Wait for the child to be reaped before deleting its temporary working directory.
      const clean = () => { if (own) fs.rmSync(cwd,{recursive:true,force:true}); error ? reject(error) : resolve(models); };
      if (child && child.exitCode === null && child.signalCode === null) child.once('close',clean); else clean();
    };
    try { child=spawn(program,args,{cwd,env,detached:true,stdio:['pipe','pipe','ignore']}); } catch (e) { finish(e); return; }
    timer=setTimeout(()=>finish(Error('Model discovery timed out')),timeout);
    child.on('error',()=>finish(Error('Model discovery unavailable')));
    child.stdin.on('error',()=>finish(Error('Model metadata input closed')));
    child.stdout.on('data',chunk=>{
      bytes+=chunk.length; if(bytes>1024*1024) {finish(Error('Model catalog too large'));return;}
      text+=chunk.toString();
      if(harness!=='claude') return;
      let at;
      while((at=text.indexOf('\n'))>=0) {
        const line=text.slice(0,at);text=text.slice(at+1);
        let value;try {value=JSON.parse(line)} catch {finish(Error('Invalid model metadata'));return;}
        if(value.type==='control_response' && value.response?.request_id==='overseer-models') {
          const response=value.response;
          const picked=response.subtype==='success' ? pick(response.response) : undefined;
          if(picked===undefined) finish(Error('Model catalog unavailable'));
          else finish(null,picked);
          return;
        }
      }
    });
    child.on('close',code=>{
      if(done) return;
      if(harness==='opencode' && code===0) finish(null,text.split(/\r?\n/).filter(valid).map(model=>({model})));
      else finish(Error('Model catalog unavailable'));
    });
    if(harness==='claude') child.stdin.write(JSON.stringify({type:'control_request',request_id:'overseer-models',request:{subtype:'initialize'}})+'\n');
    else child.stdin.end();
  });
}
class ModelDiscovery {
  constructor(client,now=Date.now) {this.client=client;this.now=now;this.cache=new Map();this.pending=new Map();}
  forget(id) {
    this.cache.delete(id);
    this.pending.delete(id);
  }
  statusChanged(id, before, now) {
    if (!before || now.deferred) return;
    // A desktop login can switch accounts while still reporting signed in.
    const identity = status => status.identity?.account_fingerprint || status.identity?.fingerprint;
    if (before.logged_in !== now.logged_in || before.installed !== now.installed || before.off !== now.off ||
        before.method !== now.method || before.manual_only !== now.manual_only ||
        identity(before) !== identity(now) || before.identity?.plan !== now.identity?.plan) this.forget(id);
  }
  read(account) {
    const { id } = account;
    const empty = () => ({ models: [], checked: this.now(), stale: true });
    if (account.unusable || account.usable === false) {
      this.forget(id);
      return Promise.resolve(empty());
    }
    if (this.pending.has(id)) return this.pending.get(id);
    const now = this.now(), cached = this.cache.get(id);
    // An Antigravity account with no list yet (agy had not answered the account check) is asked
    // again soon: its list is one call to the daemon, never a process.
    const keep = cached?.stale && !cached.models.length && account.harnesses?.includes('antigravity') ? 5000 : 300000;
    if (cached && now >= cached.checked && now - cached.checked < keep) return Promise.resolve(cached);
    const task = this.collect(account).then(
      models => ({ models, checked: this.now(), stale: false }),
      () => ({ models: cached?.models || [], checked: this.now(), stale: true }),
    ).then(result => {
      // A newer sign-in owns the cache and its own pending request.
      if (this.pending.get(id) !== task) return this.cache.get(id) || empty();
      this.cache.set(id, result);
      this.pending.delete(id);
      return result;
    });
    this.pending.set(id, task);
    return task;
  }
  async collect(account) {
    if(!account.installed) throw Error('Harness not installed');
    if(account.harnesses?.includes('codex')) {
      const result=await this.client.request('auto.models.refresh',{profile_id:account.id,timeout_ms:4000});
      return normalize(result.catalog?.models);
    }
    if(account.harnesses?.includes('antigravity')) return antigravityModels((await this.client.request('antigravity.catalog',{profile_id:account.id})).catalog);
    const harness=account.harnesses?.includes('claude') ? 'claude' : account.harnesses?.includes('opencode') ? 'opencode' : undefined;
    if(!harness) throw Error('Model discovery unavailable');
    // This existing RPC only supplies executable/profile paths. Its login argv is never executed.
    const launch=await this.client.request('profile.login_command',{id:account.id});
    return normalize(await readCLI(launch.program,harness,launch.env));
  }
}
// G3: the descriptions of the commands Claude Code offers in a worktree, from the same metadata-only
// `initialize` answer (its `commands`: name, description, argumentHint). Read in the run's worktree,
// so project commands and skills are included; hooks and MCP servers stay off; never a prompt.
function normalizeCommands(raw) {
  const seen = new Set(), text = (v, n) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '';
  return (Array.isArray(raw) ? raw : []).slice(0, 1024).flatMap(c => {
    const name = typeof c?.name === 'string' ? c.name.trim().replace(/^\//, '') : '';
    if (!/^[\w.:-]{1,128}$/u.test(name) || seen.has(name)) return [];
    seen.add(name);
    return [{ name, description: text(c.description, 300), hint: text(c.argumentHint, 120), ...(c.builtin === true ? { builtin: true } : {}) }];
  });
}
class CommandDiscovery {
  constructor(client, now = Date.now, read = readCLI) { this.client = client; this.now = now; this.readCLI = read; this.cache = new Map(); this.pending = new Map(); this.terminal = new Map(); }
  /** An agent of this account reported its session's commands: remember which need Claude Code's own terminal. */
  noteReported(profileId, payload) { if (profileId && Array.isArray(payload?.terminal)) this.terminal.set(profileId, { terminal: new Set(payload.terminal), skills: new Set(payload.skills || []) }); }
  /** {profileId, harness, cwd} -> {commands, checked} or {commands: [], unavailable: true}. Cached five minutes. */
  read(query) {
    // The `initialize` answer does not say which commands are bound to Claude Code's terminal or
    // are skills; the account's latest `system/init` does, so those are left out or marked here too.
    const known = this.terminal.get(query.profileId);
    return this.readAll(query).then(r => known ? { ...r, commands: r.commands.filter(c => !known.terminal.has(c.name)).map(c => known.skills.has(c.name) ? { ...c, skill: true } : c) } : r);
  }
  readAll({ profileId, harness, cwd }) {
    const key = `${profileId}\n${cwd}`;
    if (this.pending.has(key)) return this.pending.get(key);
    const cached = this.cache.get(key), now = this.now();
    if (cached && now - cached.checked < 300000) return Promise.resolve(cached);
    const task = (async () => {
      if (harness !== 'claude' || !cwd || !fs.existsSync(cwd)) throw Error('Command list unavailable');
      const launch = await this.client.request('profile.login_command', { id: profileId });
      return normalizeCommands(await this.readCLI(launch.program, 'claude', launch.env, 10000, { cwd, pick: r => Array.isArray(r?.commands) ? r.commands : undefined }));
    })().then(commands => ({ commands, checked: this.now() }), () => ({ commands: cached?.commands || [], checked: this.now(), unavailable: !cached }))
      .then(result => { this.cache.set(key, result); return result; }).finally(() => this.pending.delete(key));
    this.pending.set(key, task); return task;
  }
}
module.exports={ModelDiscovery,CommandDiscovery,normalize,normalizeCommands,readCLI};
