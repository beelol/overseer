#!/usr/bin/env node
// SYNTHETIC account CLI fixture (not a live harness): stands in for `codex` and `claude`
// account commands so account governance can be tested without real logins.
//   codex:  --version | login [--device-auth] | login status | logout      (CODEX_HOME/auth.json)
//           app-server: initialize, account/read (the account's email and plan, AC-235), and a
//           thread whose turns answer at once with the thread's approval policy and sandbox
//   claude: --version | auth login | auth status | auth logout            (CLAUDE_CONFIG_DIR/.fixture-login.json)
//           auth login waits at its prompt for a pasted code when $FIXTURE_CLAUDE_LOGIN_WAITS is set
// `login` signs in as the account named in $FIXTURE_LOGIN_ACCOUNT_FILE ("name:plan", or
// "name:plan:email"; the email is name@example.invalid unless given).
//   claude -p (stream-json): one turn that fails with authentication_failed unless signed in,
//           so expired/missing logins and re-sign-in can be exercised end to end; a prompt
//           saying "use up the limit" ends on the account's usage limit instead (not the envelope
//           of a handoff, nor a turn sent again on the next account: the next account answers it).
//   codex exec [resume <id>] --json ... -- <prompt>: one synthetic turn (fails unless signed in);
//           also writes a session log with rate limits ($FIXTURE_CODEX_USED percent of 5 hours).
// Default homes: $OVERSEER_TEST_SYSTEM_HOME or $HOME. Tokens are fake unsigned JWTs.
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('account-fixture 0.0.0 (synthetic)'); process.exit(0); }
const base = process.env.OVERSEER_TEST_SYSTEM_HOME || process.env.HOME;
const next = () => { const [name, plan, email] = fs.readFileSync(process.env.FIXTURE_LOGIN_ACCOUNT_FILE, 'utf8').trim().split(':'); return { name, plan: plan || 'plus', email: email || `${name}@example.invalid` }; };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
if (args.includes('-p')) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(base, '.claude');
  const out = o => process.stdout.write(JSON.stringify(o) + '\n');
  const sid = 'account-fixture-session';
  require('readline').createInterface({ input: process.stdin }).once('line', line => {
    out({ type: 'system', subtype: 'init', session_id: sid, model: 'fixture', cwd: process.cwd(), tools: [] });
    const file = path.join(dir, '.fixture-login.json');
    let said = ''; try { const c = JSON.parse(line).message?.content; said = Array.isArray(c) ? c.map(x => x.text || '').join('\n') : String(c || ''); } catch { /* not a message */ }
    // A turn sent again on the next account (the conversation so far rides beside it in the appended
    // system prompt when the task keeps its run) is answered there, like a handoff's envelope.
    // Only a move for this limit: an owner's earlier switch also carries the conversation, and its
    // next "use up the limit" still reaches the new account's own limit.
    const resent = args.some(a => /\[From Overseer: this task moved from the account [^\n]*reached its usage limit/.test(a));
    // Overseer's own turn quotes its agents' prompts in its state: that is not this account's limit.
    const overseerState = /<overseer-state>/.test(said);
    if (fs.existsSync(file) && /use up the limit/.test(said) && !/^You are continuing a task/.test(said.trim()) && !resent && !overseerState) {
      // "use up the limit" in the prompt: this account's usage limit, typed as Claude Code types it
      // (fixtures/harness-errors/claude/plan_usage_limit.jsonl): api_error usage_limit_reached with
      // the refusal's own rate_limit_info. Overseer reads the kind and the reset from those fields.
      const msg = "You've hit your limit · resets 5pm";
      const rate_limit_info = { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600, rateLimitType: 'five_hour',
        overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false };
      out({ type: 'rate_limit_event', rate_limit_info, session_id: sid });
      out({ type: 'assistant', session_id: sid, error: 'rate_limit', is_api_error_message: true, api_error_status: 429,
        api_error: 'usage_limit_reached', api_error_params: { rate_limit_info }, message: { role: 'assistant', content: [{ type: 'text', text: msg }] } });
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: msg, session_id: sid, usage: {} });
    } else if (!fs.existsSync(file)) {
      const msg = 'Failed to authenticate: OAuth session expired and could not be refreshed';
      out({ type: 'assistant', session_id: sid, error: 'authentication_failed', message: { role: 'assistant', content: [{ type: 'text', text: msg }] } });
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: msg, session_id: sid, usage: {} });
    } else {
      const who = JSON.parse(fs.readFileSync(file, 'utf8')).email;
      out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: `hello from ${who}` }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sid, usage: { input_tokens: 1, output_tokens: 1 } });
    }
    setTimeout(() => process.exit(0), 100);
  });
  return;
}
if (args[0] === 'auth') {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(base, '.claude');
  const file = path.join(dir, '.fixture-login.json');
  if (args[1] === 'status') {
    const d = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    // Signed out: recorded 2.1.332 answer, exit 1.
    if (!d) { process.stdout.write(fs.readFileSync(path.join(__dirname, '../claude-config/auth-status-signed-out-2.1.332.json'))); process.exit(1); }
    console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: d.email, subscriptionType: d.plan }));
  } else if (args[1] === 'login') {
    const signIn = () => {
      const a = next(); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ email: a.email, plan: a.plan }));
      console.log(`Login successful (fixture account ${a.name}).`);
    };
    // $FIXTURE_CLAUDE_LOGIN_WAITS: the sign-in waits at its prompt, as Claude Code's does while the
    // person signs in on its browser page (its own words, with a made-up link), until a code is pasted.
    if (process.env.FIXTURE_CLAUDE_LOGIN_WAITS) {
      process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.example.invalid/oauth/authorize?code=true\nPaste code here if prompted > ");
      require('readline').createInterface({ input: process.stdin }).once('line', () => { signIn(); process.exit(0); });
      return;
    }
    signIn();
  } else if (args[1] === 'logout') { fs.rmSync(file, { force: true }); console.log('Successfully logged out.'); }
  process.exit(0);
}
const dir = process.env.CODEX_HOME || path.join(base, '.codex');
const auth = path.join(dir, 'auth.json');
// Codex's session log (CODEX_HOME/sessions/…/rollout-*.jsonl), which Codex writes whatever its
// transport: its token_count carries the account's rate limits, which Overseer reads for usage.
const writeRollout = thread => {
  const used = Number(process.env.FIXTURE_CODEX_USED || 20);
  const day = path.join(dir, 'sessions', '2026', '09', '26'); fs.mkdirSync(day, { recursive: true });
  const reset = Math.floor(Date.now() / 1000) + 3600;
  fs.appendFileSync(path.join(day, `rollout-fixture-${thread}.jsonl`), JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: reset }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: reset + 86400 * 3 }, plan_type: 'plus' } } }) + '\n');
};
if (args[0] === 'exec') {
  const out = o => process.stdout.write(JSON.stringify(o) + '\n');
  const resume = args[1] === 'resume' ? args[2] : undefined;
  const thread = resume || 'fixture-thread-' + process.pid;
  const prompt = args[args.indexOf('--') + 1] || '';
  out({ type: 'thread.started', thread_id: thread });
  out({ type: 'turn.started' });
  if (!fs.existsSync(auth)) { out({ type: 'error', message: 'unexpected status 401 Unauthorized: token expired' }); out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1); }
  writeRollout(thread);
  setTimeout(() => {
    out({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: `codex fixture reply to: ${prompt.split('\n')[0]}` } });
    out({ type: 'turn.completed', usage: { input_tokens: 12, cached_input_tokens: 0, output_tokens: 5 } });
    process.exit(0);
  }, Number(process.env.FIXTURE_CODEX_DELAY_MS || 200));
  return;
}
if (args[0] === 'app-server') {
  // Codex's app server, as far as Overseer uses it with an account: who is signed in, and a
  // thread whose turns answer at once (failing unless signed in), so a task that asks first
  // runs on Codex here too. The thread's approval policy and sandbox are said in the answer.
  // Served as `codex app-server` serves (stdio, or `--listen unix://` with one client per
  // connection): app-server-transport.js.
  let connections = 0;
  require('./app-server-transport').serve(process.argv, out => {
  let thread = `fixture-app-thread-${process.pid}${connections++ ? '-' + connections : ''}`, policy = {}, pending = null;
  return { close() {}, onLine(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'account-fixture' } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      if (m.params?.threadId) thread = m.params.threadId;
      policy = { approval: m.params?.approvalPolicy ?? null, sandbox: m.params?.sandbox ?? null };
      out({ id: m.id, result: { thread: { id: thread }, model: 'fixture' } });
      out({ method: 'thread/started', params: { thread: { id: thread } } });
    } else if (m.method === 'turn/start') {
      const prompt = (m.params?.input || []).map(i => i.text || '').join('\n');
      const turn = `turn-${Date.now()}`;
      out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
      out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
      if (!fs.existsSync(auth)) { out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'failed', error: { message: 'unexpected status 401 Unauthorized: token expired' } } } }); return; }
      writeRollout(thread);
      const text = `codex app fixture reply (approval ${policy.approval}, sandbox ${typeof policy.sandbox === 'string' ? policy.sandbox : JSON.stringify(policy.sandbox)}) to: ${prompt.split('\n').pop()}`;
      const finish = () => {
        pending = null;
        out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: `msg-${turn}`, text } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      };
      // FIXTURE_CODEX_DELAY_MS: the turn takes that long, so it can be stopped while it runs.
      if (process.env.FIXTURE_CODEX_DELAY_MS) pending = { turn, timer: setTimeout(finish, Number(process.env.FIXTURE_CODEX_DELAY_MS)) };
      else finish();
    } else if (m.method === 'turn/interrupt') {
      out({ id: m.id, result: {} });
      // Codex ends an interrupted turn with status "interrupted".
      if (pending) { clearTimeout(pending.timer); out({ method: 'turn/completed', params: { threadId: thread, turn: { id: pending.turn, status: 'interrupted', error: null } } }); pending = null; }
    }
    else if (m.method === 'account/read') {
      if (!fs.existsSync(auth)) { out({ id: m.id, result: { account: null, requiresOpenaiAuth: true } }); return; }
      const token = JSON.parse(fs.readFileSync(auth, 'utf8')).tokens.id_token;
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      out({ id: m.id, result: { account: { type: 'chatgpt', email: claims.email || null, planType: claims['https://api.openai.com/auth'].chatgpt_plan_type }, requiresOpenaiAuth: true } });
    } else if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
  } };
  });
  return;
}
if (args[0] === 'login' && args[1] === 'status') {
  if (fs.existsSync(auth)) { console.log('Logged in using ChatGPT'); process.exit(0); }
  console.log('Not logged in'); process.exit(1);
} else if (args[0] === 'login' && args.includes('--device-auth') && process.env.FIXTURE_DEVICE_APPROVAL_FILE) {
  // The device-code flow as the live CLI prints it: an address and a one-time code, then it waits
  // until the person approves in a browser (here: until $FIXTURE_DEVICE_APPROVAL_FILE exists).
  console.log('Follow these steps to sign in with ChatGPT using device code authorization:\n');
  console.log('1. Open this link in your browser and sign in to your account');
  console.log('   \x1b[94mhttps://auth.example.invalid/codex/device\x1b[0m\n');
  console.log('2. Enter this one-time code (expires in 15 minutes)');
  console.log('   \x1b[1mFXTR-C0DE1\x1b[0m\n');
  const started = Date.now();
  const timer = setInterval(() => {
    if (fs.existsSync(process.env.FIXTURE_DEVICE_APPROVAL_FILE)) {
      clearInterval(timer);
      const a = next(); fs.mkdirSync(dir, { recursive: true });
      const claims = { sub: 'user-' + a.name, email: a.email, 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-' + a.name, chatgpt_user_id: 'user-' + a.name, chatgpt_plan_type: a.plan } };
      fs.writeFileSync(auth, JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `${b64({ alg: 'none' })}.${b64(claims)}.`, access_token: 'fixture', refresh_token: 'fixture' } }));
      console.log(`Successfully logged in with a device code (fixture account ${a.name}).`);
      process.exit(0);
    }
    if (Date.now() - started > 60000) { console.log('The code expired.'); process.exit(1); }
  }, 100);
  return;
} else if (args[0] === 'login') {
  const a = next(); fs.mkdirSync(dir, { recursive: true });
  const claims = { sub: 'user-' + a.name, email: a.email, 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-' + a.name, chatgpt_user_id: 'user-' + a.name, chatgpt_plan_type: a.plan } };
  fs.writeFileSync(auth, JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `${b64({ alg: 'none' })}.${b64(claims)}.`, access_token: 'fixture', refresh_token: 'fixture' } }));
  console.log(`Successfully logged in${args.includes('--device-auth') ? ' with a device code' : ''} (fixture account ${a.name}).`);
} else if (args[0] === 'logout') { fs.rmSync(auth, { force: true }); console.log('Successfully logged out'); }
