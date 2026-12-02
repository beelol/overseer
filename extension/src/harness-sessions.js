// G5: "Open a Claude Code or Codex session…". `claude --resume` and `codex resume` go back to any
// past session; this lists each account's past sessions for the folders open here (the daemon
// reads them, from each account's own folder), and continues the one you pick as an Overseer agent:
// Local in the session's own folder by default, or in a new worktree. Its next message resumes the
// harness's own session. Nothing leaves the Mac: the picker says which folders it read.
const os = require('os');
const path = require('path');

const NAMES = { claude: 'Claude Code', codex: 'Codex' };
const ICONS = { claude: 'sparkle', codex: 'terminal' };

/** `~/x` for a path under the home folder. */
function tilde(p, home = os.homedir()) {
  if (!p) return '';
  return home && (p === home || p.startsWith(home + path.sep)) ? '~' + p.slice(home.length) : p;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", else the date. */
function ago(ms, now = Date.now()) {
  if (!ms) return 'unknown time';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

function count(s) {
  const n = s.messages || 0;
  return `${n}${s.messages_capped ? '+' : ''} message${n === 1 && !s.messages_capped ? '' : 's'}`;
}

function quote(text, limit = 70) {
  const line = String(text || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  return line.length > limit ? line.slice(0, limit - 1) + '…' : line;
}

/** Which account a session belongs to, as the Accounts list names it. */
function account(s) {
  return s.account_kind === 'desktop' ? `${NAMES[s.harness]} desktop login` : s.profile_name || 'Overseer account';
}

/** One quick-pick row per session, newest first (the daemon's order is kept). */
function pickerItems(result, { now = Date.now(), home = os.homedir() } = {}) {
  const sessions = (result && result.sessions) || [];
  // The account is named when it is not the desktop login, or when one harness has several.
  const per = new Map();
  for (const s of sessions) per.set(s.harness, new Set([...(per.get(s.harness) || []), s.profile_id]));
  return sessions.map(s => {
    const title = quote(s.title || s.first_prompt, 80) || 'Untitled session';
    const first = quote(s.first_prompt);
    const where = [tilde(s.cwd, home), s.branch].filter(Boolean).join(' · ');
    const detail = [
      !s.exists ? 'Its folder is gone' : !s.git ? 'Not in a Git repository, so it cannot be opened here' : '',
      first && first !== title.replace(/…$/, '') ? `“${first}”` : '',
      count(s), where, per.get(s.harness).size > 1 || s.account_kind !== 'desktop' ? account(s) : '',
    ].filter(Boolean).join(' · ');
    return { label: `$(${ICONS[s.harness] || 'history'}) ${title}`, description: `${NAMES[s.harness] || s.harness} · ${ago(s.last_activity_ms, now)}`, detail, session: s };
  });
}

/** What the picker says it read: each account's folder, on this Mac. */
function readLine(result, home = os.homedir()) {
  // The daemon lists accounts in profile order, which is not fixed: name Claude Code's folders, then Codex's.
  const rank = r => ({ claude: 0, codex: 1 }[r.harness] ?? 2);
  const read = ((result && result.read) || []).map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(e => e.r);
  const folders = [...new Set(read.map(r => tilde(r.folder, home)))];
  return folders.length ? `Read on this Mac from ${folders.join(' and ')}; nothing leaves it.` : 'No Claude Code or Codex account to read.';
}

function placeholder(result, home = os.homedir()) {
  const folders = ((result && result.folders) || []).map(f => tilde(f, home));
  return `Sessions in ${folders.join(', ') || 'this folder'}, newest first. ${readLine(result, home)}`;
}

/** Where it continues: your checkout (the session's folder) first; a worktree only in a Git repository. */
function modeItems(s, home = os.homedir()) {
  const name = NAMES[s.harness];
  const items = [{ label: '$(folder) Local', description: tilde(s.cwd, home), detail: `Your checkout, the session's own folder: ${NAMES[s.harness]} resumes its own session there`, mode: 'current' }];
  if (s.git) items.push({ label: '$(git-branch) Worktree', description: 'a new worktree from HEAD', detail: s.harness === 'claude'
    ? `${name} resumes a session only in its own folder, so in a worktree the new session is given the conversation so far`
    : `${name} resumes the session by its id in the new worktree`, mode: 'worktree' });
  return items;
}

/**
 * The command. `folders`: the folders open here (else one you choose with `chooseFolder`);
 * `pick`: the editor's quick pick; `info`: a message; `selectRun`: opens the new agent.
 */
async function openHarnessSession({ client, model, folders, pick, chooseFolder, info, selectRun, home = os.homedir() }) {
  let roots = (folders || []).filter(Boolean);
  if (!roots.length) {
    const chosen = await chooseFolder();
    if (!chosen) return undefined;
    roots = [chosen];
  }
  const result = await client.request('harness.sessions', { folders: roots });
  if (!result.sessions || !result.sessions.length) {
    info(`No Claude Code or Codex sessions in ${roots.map(r => tilde(r, home)).join(', ')}. ${readLine(result, home)}`);
    return undefined;
  }
  const chosen = await pick(pickerItems(result, { home }), { title: 'Open a Claude Code or Codex session', placeHolder: placeholder(result, home), matchOnDescription: true, matchOnDetail: true });
  if (!chosen) return undefined;
  const s = chosen.session;
  if (!s.exists) throw new Error(`The session's folder ${tilde(s.cwd, home)} is no longer there.`);
  if (!s.git) throw new Error(`${tilde(s.cwd, home)} is not in a Git repository; Overseer agents work in one.`);
  const where = await pick(modeItems(s, home), { title: `Continue “${quote(s.title || s.first_prompt, 50)}” where?` });
  if (!where) return undefined;
  const made = await client.request('harness.session.open', { harness: s.harness, profile_id: s.profile_id, session_id: s.session_id, workspace_mode: where.mode });
  await model.refresh?.();
  await selectRun(made.run.id);
  return made;
}

module.exports = { openHarnessSession, pickerItems, modeItems, placeholder, readLine, ago, tilde };
