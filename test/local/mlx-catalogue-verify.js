#!/usr/bin/env node
// One real Apple-Silicon MLX catalogue qualification for AC-87. The daemon, MLX runtime, model,
// OpenCode profile and repository all live under one disposable OVERSEER_HOME. The selected model
// must edit a file and run the repository's test once. No account and no paid tokens are used.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync, execFileSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
const bin = process.env.OVERSEERD || path.join(root, 'target/debug/overseerd');
const out = process.env.OUT || path.join(root, 'docs/verification/evidence/ac-87');
const model = process.argv[2] || 'qwen2.5-coder-7b-instruct-4bit';
const tag = process.argv[3] || 'qwen2.5-coder:7b';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-mlx-catalogue-'));
const env = { ...process.env, OVERSEER_HOME: home };
const log = [];
const result = { on: new Date().toISOString().slice(0, 10), runtime: 'mlx', model, tag, checks: [] };
const say = line => { console.log(line); log.push(line); };
const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); say(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function ctl(method, params) {
  const call = spawnSync(bin, ['ctl', method, JSON.stringify(params || {})], { env, encoding: 'utf8', timeout: 1800000, maxBuffer: 64 * 1024 * 1024 });
  const answer = JSON.parse((call.stdout || '').split('\n')[0] || '{"error":{"message":"no answer"}}');
  return answer.error ? { error: answer.error.message } : answer.result;
}
const state = () => ctl('state');
const events = id => ctl('events.list', { run_id: id, limit: 5000 }).events || [];
const redact = text => text.split(home).join('/OVERSEER_HOME').split(os.homedir()).join('~').replace(new RegExp(`(?<![A-Za-z0-9])${os.userInfo().username}(?![A-Za-z0-9])`, 'g'), 'USER');
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(error => error ? reject(error) : resolve(port));
  });
});

(async () => {
  env.OVERSEER_MLX_URL = `http://127.0.0.1:${await freePort()}`;
  const daemon = spawn(bin, ['serve'], { env, stdio: 'ignore' });
  let ownedServer = false;
  try {
    for (let i = 0; i < 100 && ctl('hello').error; i++) await sleep(100);
    const hello = ctl('hello');
    const harness = (ctl('harness.list') || []).find(entry => entry.harness === 'opencode-serve');
    if (!harness || !harness.installed) throw new Error('OpenCode is not installed');
    const settings = ctl('settings.set', { values: { allowModelDownloads: true, allowOllamaInstall: true, allowUnverifiedModels: true, allowedLocalModels: [tag], localHarness: 'opencode' } });
    if (settings.error) throw new Error(settings.error);
    ctl('connection.check');
    const before = ctl('local.models');
    const variant = (before.runtime_variants || []).find(entry => entry.runtime === 'mlx' && entry.model === model);
    if (!variant) throw new Error(`${model} is not in the MLX catalogue`);
    const memory = before.memory;
    say(`overseerd ${hello.version}; OpenCode ${harness.version}; MLX-LM ${ctl('mlx.status').version}; ${os.type()} ${os.release()} ${os.arch()}`);
    say(`model ${model}; pinned source ${variant.source}; revision ${variant.revision}; ${Math.round(variant.disk_bytes / 2 ** 20)} MiB`);
    say(`memory before: ${Math.round(memory.available / 2 ** 20)} MiB available of ${Math.round(memory.total / 2 ** 20)} MiB; pressure ${memory.pressure}`);
    const downloaded = ctl('mlx.download', { model, confirm: true });
    if (downloaded.error) throw new Error(downloaded.error);
    check('the pinned model downloads only after model-download authority and confirmation', downloaded.installed === true && downloaded.model === model, JSON.stringify(downloaded));

    const repo = path.join(home, 'repo');
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    git('init', '-q', '-b', 'main'); git('config', 'user.name', 'T'); git('config', 'user.email', 't@example.invalid'); git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'verify.js'), "const fs=require('fs');const p='answer.txt';if(!fs.existsSync(p)||fs.readFileSync(p,'utf8').trim()!=='hello from mlx')process.exit(1);console.log('PASS answer.txt');\n");
    fs.writeFileSync(path.join(repo, 'README.md'), '# MLX qualification\n');
    git('add', '.'); git('commit', '-q', '-m', 'base');
    const prompt = 'Create answer.txt in the current directory containing exactly: hello from mlx. Then run node verify.js. Reply with the single word done only after the test prints PASS.';
    const created = ctl('task.create', { repo, harness: 'opencode-serve', model: `mlx/${model}`, permission_mode: 'auto', title: 'AC-87 MLX qualification', prompt });
    if (created.error || created.launch_error) throw new Error(created.error || created.launch_error);
    const id = created.run.id;
    const started = Date.now();
    let run;
    while (Date.now() - started < 600000) {
      run = state().runs.find(candidate => candidate.id === id);
      if (!['queued', 'starting', 'running', 'waiting_for_user'].includes(run.status)) break;
      await sleep(500);
    }
    if (run && ['queued', 'starting', 'running', 'waiting_for_user'].includes(run.status)) {
      ctl('run.interrupt', { run_id: id });
      throw new Error('the one qualification turn did not finish within 600 seconds');
    }
    const workspace = state().workspaces.find(candidate => candidate.id === created.workspace.id);
    const answer = path.join(workspace.path, 'answer.txt');
    const ev = events(id);
    const local = ev.find(event => event.kind === 'local_model');
    const tools = ev.filter(event => event.kind === 'tool').map(event => event.payload.summary || event.payload.name);
    const tested = tools.some(tool => /node verify\.js/.test(tool));
    const edited = fs.existsSync(answer) && fs.readFileSync(answer, 'utf8').trim() === 'hello from mlx';
    check('the daemon selected the exact MLX runtime and model inside the fresh memory budget', local && local.payload.runtime === 'mlx' && local.payload.model === `mlx/${model}` && local.payload.bytes <= local.payload.budget.budget, local && JSON.stringify(local.payload));
    check('the real local model edited the repository', edited, edited ? fs.readFileSync(answer, 'utf8').trim() : 'answer.txt missing or wrong');
    check('the real local model ran the repository test', tested, tools.join(' | ') || 'no tools');
    check('the one qualification turn completed', run && run.status === 'completed', run && `${run.status}: ${run.exit_reason || ''}`);
    result.run = { status: run && run.status, model: run && run.model, harness_version: run && run.harness_version, seconds: Math.round((Date.now() - started) / 100) / 10, tools, local_model: local && local.payload };
    result.passed = result.checks.every(item => item.ok);
    ownedServer = ctl('mlx.status').server !== null;
  } catch (error) {
    result.error = error.message;
    result.passed = false;
    say(`FAIL  qualification stopped — ${error.message}`);
  } finally {
    const serverLog = path.join(home, 'mlx', 'serve.log');
    if (fs.existsSync(serverLog)) result.server_log = redact(fs.readFileSync(serverLog, 'utf8')).slice(-16000);
    for (const run of (state().runs || []).filter(run => ['queued', 'starting', 'running', 'waiting_for_user'].includes(run.status))) ctl('run.interrupt', { run_id: run.id });
    if (ownedServer || ctl('mlx.status').server) ctl('mlx.stop');
    ctl('daemon.shutdown');
    daemon.kill();
    spawnSync('/usr/bin/pkill', ['-f', home]);
    fs.mkdirSync(out, { recursive: true });
    const base = `mlx-${model.replace(/[^a-z0-9.+-]+/gi, '-')}`;
    fs.writeFileSync(path.join(out, `${base}.txt`), redact(log.join('\n')) + '\n');
    fs.writeFileSync(path.join(out, `${base}.json`), redact(JSON.stringify(result, null, 2)) + '\n');
    fs.rmSync(home, { recursive: true, force: true });
    process.exitCode = result.passed ? 0 : 1;
  }
})();
