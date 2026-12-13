#!/usr/bin/env node
// Plays back what agy 1.5.21 answered over `agy acp` (the recordings in this folder) to whatever
// asks: the agent side of the protocol, with no model and no account. Each request gets the answer
// agy gave to the same request in a recording, with the messages agy sent along with it; a prompt is
// found by its text. A permission request agy made waits, as agy did, for the asker's answer, and a
// finished edit is made in the folder, as agy made it.
//
//   replay.js acp            (`--version` prints the recorded version)
//
// The recordings' folder ({{CWD}}) becomes the folder it runs in. With a file named `signed-out` in
// $HOME, or AGY_REPLAY_SIGNED_OUT=1, a session cannot start, as agy answered when signed out
// (signed-out.jsonl). With AGY_REPLAY_MODE_CHANGE set to one of agy's mode ids, agy's recorded
// `current_mode_update` to that mode is sent before each prompt's answer, as when agy changes its
// own mode. With AGY_REPLAY_EFFORT_CHANGE set to one of agy's thought levels, agy's recorded
// `config_option_update` showing that level (thought-level.jsonl) is sent the same way. With
// AGY_REPLAY_SKILL_USE set to a skill name, agy's recorded read of a served skill
// (../../antigravity-skill-read) is sent before each prompt's answer, naming that skill's SKILL.md in
// the session's extra workspace roots (`additionalDirectories`). With
// AGY_REPLAY_LOG set, each process's home folder, arguments and OVERSEER_* variable names, and every
// message it receives, are added to that file.
'use strict';
const fs = require('fs'), path = require('path'), readline = require('readline');

if (process.argv[2] === '--version') { console.log('1.5.21'); process.exit(0); }
if (process.argv[2] !== 'acp') { console.error('replay.js takes only acp'); process.exit(2); }

const here = __dirname, cwd = process.cwd();
const read = name => fs.readFileSync(path.join(here, name), 'utf8').split('\n').filter(Boolean)
  .map(line => JSON.parse(line.split('{{CWD}}').join(cwd)));
const signedOut = process.env.AGY_REPLAY_SIGNED_OUT === '1' || fs.existsSync(path.join(process.env.HOME || '', 'signed-out'));
const recordings = signedOut ? [read('signed-out.jsonl')] : ['session.jsonl', 'session-2.jsonl', 'resume.jsonl', 'thought-level.jsonl'].map(read);
const log = m => { if (process.env.AGY_REPLAY_LOG) fs.appendFileSync(process.env.AGY_REPLAY_LOG, JSON.stringify(m) + '\n'); };
log({ home: process.env.HOME, argv: process.argv.slice(2), overseer_env: Object.keys(process.env).filter(k => k.startsWith('OVERSEER_')).sort() });

/** Every request Overseer's side sent in a recording, with what agy sent until it answered it. */
function exchanges(rows) {
  const out = [];
  rows.forEach((row, i) => {
    if (row.dir !== 'out' || !row.msg.method || row.msg.id === undefined) return;
    const after = [];
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j];
      if (r.dir === 'in' && r.msg.id === row.msg.id && !r.msg.method) { after.push(r); break; }
      after.push(r);
    }
    out.push({ request: row.msg, after });
  });
  return out;
}
const known = recordings.flatMap(exchanges);

/** agy's recorded update saying its mode is now `id` (AGY_REPLAY_MODE_CHANGE), if asked for. */
const modeChange = process.env.AGY_REPLAY_MODE_CHANGE && recordings.flat().map(r => r.msg)
  .find(m => m.method === 'session/update' && m.params.update.sessionUpdate === 'current_mode_update' && m.params.update.currentModeId === process.env.AGY_REPLAY_MODE_CHANGE);
/** agy's recorded update showing thought level `level` (AGY_REPLAY_EFFORT_CHANGE), if asked for. */
const effortChange = process.env.AGY_REPLAY_EFFORT_CHANGE && read('thought-level.jsonl').map(r => r.msg)
  .find(m => m.method === 'session/update' && m.params.update.sessionUpdate === 'config_option_update'
    && m.params.update.configOptions.some(o => o.id === 'thought_level' && o.currentValue === process.env.AGY_REPLAY_EFFORT_CHANGE));

/** agy 1.5.25's recorded skill read, for AGY_REPLAY_SKILL_USE: its tool_call and tool_call_update. */
const skillUse = process.env.AGY_REPLAY_SKILL_USE;
const skillRead = skillUse && fs.readFileSync(path.join(here, '../../antigravity-skill-read/updates.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(JSON.parse).filter(u => u.sessionUpdate.startsWith('tool_call'));
let roots = [];
function sendSkillRead(sessionId) {
  const root = roots.find(r => fs.existsSync(path.join(r, '.agents/skills', skillUse, 'SKILL.md')));
  if (!root) return;
  const file = path.join(root, '.agents/skills', skillUse, 'SKILL.md');
  const recorded = '/probe/served-root/.agents/skills/live-check/SKILL.md';
  for (const u of skillRead) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: JSON.parse(JSON.stringify(u).split(recorded).join(file)) } });
}

const promptText = p => ((p.params && p.params.prompt) || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
function find(msg) {
  const same = known.filter(e => e.request.method === msg.method);
  switch (msg.method) {
    case 'session/prompt': return same.find(e => promptText(e.request) === promptText(msg));
    case 'session/set_mode': return same.find(e => e.request.params.modeId === msg.params.modeId);
    case 'session/set_model': return same.find(e => e.request.params.modelId === msg.params.modelId);
    case 'session/set_config_option': return same.find(e => e.request.params.configId === msg.params.configId && e.request.params.value === msg.params.value);
    default: return same[0];
  }
}

const send = m => process.stdout.write(JSON.stringify(m) + '\n');
const replies = new Map(); // a permission request's id → what to do once it is answered
let busy = Promise.resolve();

/** A finished edit agy reported, made in the folder as agy made it: the recorded file's new text
 * (an ACP `diff`, which carries the whole file). Only files in the folder it runs in. */
function applied(m) {
  const u = m.method === 'session/update' && m.params.update;
  if (!u || u.status !== 'completed') return;
  for (const c of u.content || []) {
    if (!c || c.type !== 'diff' || typeof c.newText !== 'string' || !String(c.path).startsWith(cwd + '/')) continue;
    fs.mkdirSync(path.dirname(c.path), { recursive: true });
    fs.writeFileSync(c.path, c.newText);
  }
}

/** Sends what agy sent for `exchange`, as answers to `id`, waiting where agy waited. */
async function play(exchange, id) {
  for (const row of exchange.after) {
    const m = { ...row.msg };
    if (row.dir === 'out') continue; // what the recording's client sent: the asker sends its own
    // agy says each mode it was set to after answering, so a recording that set two modes in a row
    // holds the first one's update inside the second's answer: it belongs to a request not made here.
    const u = m.method === 'session/update' && m.params.update;
    if (u && u.sessionUpdate === 'current_mode_update' && exchange.request.method === 'session/set_mode' && u.currentModeId !== exchange.request.params.modeId) continue;
    if (m.method === 'session/request_permission') {
      const asked = `replay-${m.id}-${Date.now()}`;
      m.id = asked;
      await new Promise(resolve => { replies.set(asked, resolve); send(m); });
      continue;
    }
    if (!m.method) m.id = id; // the answer to the request being played
    send(m);
    applied(m);
  }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  log(msg);
  if (!msg.method && replies.has(msg.id)) { const go = replies.get(msg.id); replies.delete(msg.id); go(); return; }
  if (msg.method === 'session/cancel' || msg.id === undefined) return;
  if (msg.method === 'session/new' || msg.method === 'session/resume' || msg.method === 'session/load') roots = (msg.params && msg.params.additionalDirectories) || [];
  // Each request is answered in turn, as agy does on one connection.
  busy = busy.then(async () => {
    const exchange = find(msg);
    if (!exchange) { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `the recordings hold no answer to ${msg.method}` } }); return; }
    if (modeChange && msg.method === 'session/prompt') send({ ...modeChange, params: { ...modeChange.params, sessionId: msg.params.sessionId } });
    if (skillRead && msg.method === 'session/prompt') sendSkillRead(msg.params.sessionId);
    if (effortChange && msg.method === 'session/prompt') send({ ...effortChange, params: { ...effortChange.params, sessionId: msg.params.sessionId } });
    await play(exchange, msg.id);
  });
});
