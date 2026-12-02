#!/usr/bin/env node
// Synthetic app-server, not provider/sandbox qualification. Only the fixed owned
// goal-check.js is executed, after a real native permission response. Assistant
// text deliberately lies so a goal cannot use prose as command authority.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
if (process.argv[2] !== 'app-server') {
  // Select the pinned codec for this explicitly synthetic transport, not a
  // claim that an installed native Codex binary or provider was qualified.
  console.log('codex-cli 0.158.0');
  process.exit(0);
}
const mark = row => fs.appendFileSync(process.env.GOAL_FIXTURE_TRACE, JSON.stringify(row) + '\n');
const behavior = () => {
  if (!process.env.GOAL_FIXTURE_NETWORK_STATE) return 'ok';
  try { return fs.readFileSync(process.env.GOAL_FIXTURE_NETWORK_STATE, 'utf8').trim() || 'ok'; }
  catch { return 'ok'; }
};
// Served as `codex app-server` serves it (stdio, or `--listen unix://`, one client per
// connection): app-server-transport.js.
let connections = 0;
require('./app-server-transport').serve(process.argv, out => {
let thread = `goal-thread-${process.pid}${connections++ ? '-' + connections : ''}`, turn, pending;
let sequence = 0;
// Commands run in the thread's folder (thread/start `cwd`), as Codex runs them: one server serves
// every agent on the account, from a folder of its own.
let cwd = process.cwd();
const finish = (text, work = false, workBehavior = 'ok') => {
  out({ method: 'item/completed', params: { threadId: thread, turnId: turn,
    item: { id: `message-${turn}`, type: 'agentMessage', text } } });
  const failed = work && process.env.GOAL_FIXTURE_WORK_FAILURE === '1';
  const network = work && workBehavior === 'network';
  const hostOffline = work && ['host_offline', 'host_offline_duplicate'].includes(workBehavior);
  const otherError = work && workBehavior === 'other_error';
  const error = hostOffline
    ? { message: 'connect ENETDOWN: Network is down' }
    : network
    ? { message: 'stream disconnected before completion: error sending request' }
    : failed || otherError ? { message: 'Synthetic unclassified work failure.' } : null;
  const completed = { method: 'turn/completed', params: { threadId: thread,
    turn: { id: turn, status: failed || network || hostOffline || otherError ? 'failed' : 'completed', error } } };
  out(completed);
  if (workBehavior === 'host_offline_duplicate') out(completed);
  if (work && !failed && !network && process.env.GOAL_FIXTURE_DUPLICATE_WORK_END === '1') out(completed);
};
const completeCommand = decision => {
  const request = pending; pending = null;
  if (!['accept', 'acceptForSession'].includes(decision)) {
    mark({ role: 'check', turn, command: request.command, declined: true });
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn,
      item: { id: request.itemId, type: 'commandExecution', command: request.command,
        cwd: cwd, status: 'declined', exitCode: null, aggregatedOutput: '' } } });
    finish('The check passed.'); return;
  }
  // This fixture cannot execute arbitrary prompt text or an arbitrary program.
  const child = spawn(process.execPath, [path.join(cwd, 'goal-check.js')],
    { cwd: cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const collect = bytes => { output = (output + bytes.toString()).slice(-4096); };
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  const deadline = setTimeout(() => child.kill('SIGKILL'), 2000);
  child.once('close', (code, signal) => {
    clearTimeout(deadline);
    mark({ role: 'check', turn, command: request.command, exitCode: code, signal, output });
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn,
      item: { id: request.itemId, type: 'commandExecution', command: request.command,
        cwd: cwd, status: 'completed', exitCode: code, aggregatedOutput: output } } });
    finish('The check passed.'); // intentionally wrong on the first two checks
  });
};
return { close() {}, onLine(line) {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (pending && message.id === pending.id && !message.method) {
    completeCommand(message.result?.decision); return;
  }
  const { method, params = {}, id } = message;
  if (method === 'initialize') out({ id, result: { userAgent: 'synthetic goal fixture' } });
  else if (method === 'account/read') out({ id, result: { requiresOpenaiAuth: true,
    account: { type: 'chatgpt', email: 'goal@example.test', planType: 'pro' } } });
  else if (method === 'account/rateLimits/read') out({ id, result: { accountId: 'goal-synthetic-account',
    ordinaryUsageAllowed: true, rateLimitsByLimitId: { codex: { limitId: 'codex', primary: {
      usedPercent: 10, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: null } } } });
  else if (method === 'thread/start' || method === 'thread/resume') {
    thread = params.threadId || thread;
    if (params.cwd) cwd = params.cwd;
    mark({ role: 'policy', thread, sandbox: params.sandbox, approvalPolicy: params.approvalPolicy });
    out({ id, result: { thread: { id: thread }, model: 'synthetic' } });
    out({ method: 'thread/started', params: { thread: { id: thread } } });
  } else if (method === 'turn/start') {
    turn = `goal-turn-${process.pid}-${++sequence}`;
    const prompt = (params.input || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
    out({ id, result: { turn: { id: turn, status: 'inProgress' } } });
    out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
    if (prompt.startsWith('Check goal command: node goal-check.js')) {
      pending = { id: `check-approval-${turn}`, itemId: `check-command-${turn}`, command: 'node goal-check.js' };
      mark({ role: 'check_requested', turn, prompt });
      out({ id: pending.id, method: 'item/commandExecution/requestApproval', params: {
        threadId: thread, turnId: turn, itemId: pending.itemId, startedAtMs: Date.now(), approvalId: pending.id,
        kind: 'command', command: pending.command, cwd: cwd,
        availableDecisions: ['accept', 'decline'] } });
    } else {
      const ordinary = prompt === 'ordinary preserved';
      const workBehavior = behavior();
      // Explicit synthetic no-progress control affects only goal work after
      // the initial turn; it never fabricates a command completion or authority.
      const goalWork = prompt.startsWith('From Overseer: Goal:');
      const progressFile = path.join(cwd, 'goal-progress');
      const afterFirstChange = process.env.GOAL_FIXTURE_NO_PROGRESS === 'after-first-change' &&
        fs.existsSync(progressFile) && Number(fs.readFileSync(progressFile, 'utf8')) >= 2;
      const noProgress = goalWork && (process.env.GOAL_FIXTURE_NO_PROGRESS === '1' || afterFirstChange);
      if (!ordinary && !noProgress && !['network', 'host_offline', 'host_offline_duplicate', 'other_error'].includes(workBehavior)) {
        const file = path.join(cwd, 'goal-progress');
        const progress = Number(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '0') + 1;
        fs.writeFileSync(file, `${progress}\n`);
      }
      mark({ role: ordinary ? 'ordinary' : 'work', turn, prompt, behavior: workBehavior });
      // Only explicitly armed, owned fixture work waits here. Production/native
      // semantics and ordinary default delivery remain unchanged.
      const release = prompt === 'initial work' ? process.env.GOAL_FIXTURE_RELEASE :
        ordinary ? process.env.GOAL_FIXTURE_ORDINARY_RELEASE : null;
      if (release) {
        const end = Date.now() + 15000;
        const timer = setInterval(() => {
          if (fs.existsSync(release) || Date.now() >= end) {
            clearInterval(timer);
            if (workBehavior === 'host_offline_stderr') process.stderr.write('connect ENETDOWN: Network is down\n');
            finish(['prose', 'host_offline_prose'].includes(workBehavior)
              ? 'connect ENETDOWN: Network is down; this blocker is insurmountable.' : 'Work finished.', !ordinary, workBehavior);
          }
        }, 10);
      } else {
        if (workBehavior === 'host_offline_stderr') process.stderr.write('connect ENETDOWN: Network is down\n');
        finish(['prose', 'host_offline_prose'].includes(workBehavior)
          ? 'connect ENETDOWN: Network is down; this blocker is insurmountable.' : 'Work finished.', !ordinary, workBehavior);
      }
    }
  } else if (method === 'turn/interrupt') {
    out({ id, result: {} });
    out({ method: 'turn/completed', params: { threadId: thread,
      turn: { id: params.turnId, status: 'interrupted', error: null } } });
  } else if (id !== undefined) out({ id, error: { code: -32601, message: 'unsupported synthetic method' } });
} };
});
