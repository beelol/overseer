// A preview belongs to a trusted agent's existing dev server. Never start a program or follow a URL from its output.
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const snapshots = new WeakMap();
const MAX_BYTES = 1024 * 1024;
const UNAVAILABLE = 'Start a local web server in this agent’s folder and check its port.';
class PreviewError extends Error {}

function address(port, route) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new PreviewError('Choose a port from 1024 to 65535.');
  }
  if (typeof route !== 'string' || route.length > 256 || !/^\/[a-zA-Z0-9_./-]*$/.test(route)
      || route.includes('//') || route.includes('/.') || route.includes('..')) {
    throw new PreviewError('Use a simple path beginning with a slash. Leave out links, queries and fragments.');
  }
  return { port, route };
}

// NUL delimiters keep even unusual folder names inside a single field. Query just the requested port and PID.
async function fields(args) {
  const { stdout } = await execute('/usr/sbin/lsof', ['-nP', '-a', ...args, '-F0pun'], {
    timeout: 2500, maxBuffer: 32768, encoding: 'utf8',
  });
  const records = stdout.split('\0').map(s => s.replace(/^\n/, ''));
  const values = key => records.filter(s => s.startsWith(key)).map(s => s.slice(1));
  const [pid] = values('p'), [name] = values('n');
  if (values('p').length !== 1 || values('n').length !== 1 || !/^\d+$/.test(pid)
      || values('u')[0] !== String(process.getuid())) throw new PreviewError(UNAVAILABLE);
  return { pid, name };
}

function workspace(model, runId, workspaceId) {
  const run = model.run(runId);
  const task = run && model.task(run.task_id);
  const folder = run && !run.parent_run_id && workspaceId && run.workspace_id === workspaceId && model.workspace(workspaceId)?.path;
  if (!folder || !path.isAbsolute(folder) || !task || task.archived_ms) {
    throw new PreviewError('Reopen this agent in its current workspace.');
  }
  return folder;
}

async function listener(folder, port) {
  const root = await fs.realpath(folder);
  const { pid, name } = await fields(['-iTCP:' + port, '-sTCP:LISTEN']);
  const host = name === '127.0.0.1:' + port ? '127.0.0.1' : name === '[::1]:' + port ? '::1' : '';
  if (!host) throw new PreviewError('Use a server listening on loopback only.');
  const processFolder = await fields(['-p', pid, '-d', 'cwd']);
  const cwd = await fs.realpath(processFolder.name);
  const relative = path.relative(root, cwd);
  const mismatch = new PreviewError('This server belongs to another folder. Check this agent’s port.');
  if (processFolder.pid !== pid || root === path.parse(root).root || relative.startsWith('..') || path.isAbsolute(relative)) throw mismatch;
  // A nested worktree can belong to another agent even when both are under the same repository.
  for (let dir = cwd; dir !== root; dir = path.dirname(dir)) {
    if (await fs.lstat(path.join(dir, '.git')).catch(error => { if (error.code !== 'ENOENT') throw error; })) throw mismatch;
  }
  return { host, identity: JSON.stringify([root, cwd, host, pid]) };
}

function readPage({ host, port, route }) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host, port, path: route, agent: false,
      headers: { Accept: 'text/html', 'Accept-Encoding': 'identity' },
    }, response => {
      const fail = message => { reject(new PreviewError(message)); response.destroy(); };
      response.on('error', reject);
      if (response.statusCode !== 200) return fail('The server did not return a page. Redirects are blocked.');
      if (!/^text\/html(?:;|$)/i.test(response.headers['content-type'] || '')) return fail('Choose an HTML page to preview.');
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) return fail('This page is too large to preview. Choose a page under 1 MB.');
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    const timer = setTimeout(() => request.destroy(new PreviewError('The server took too long. Try again.')), 5000);
    request.on('close', () => {
      clearTimeout(timer);
      reject(new PreviewError('The server closed the connection. Try again.'));
    });
    request.on('error', reject);
  });
}

async function verifiedPage(vscode, model, runId, target) {
  const verify = async () => {
    if (!vscode.workspace.isTrusted) throw new PreviewError('Trust this workspace to preview an app.');
    const folder = workspace(model, runId, target.workspaceId);
    const found = await listener(folder, target.port);
    if (target.identity && target.identity !== found.identity) throw new PreviewError('This server changed. Refresh the preview first.');
    return found;
  };
  const { host, identity } = await verify();
  const html = await readPage({ host, ...target });
  if ((await verify()).identity !== identity) throw new PreviewError('This server changed. Refresh the preview first.');
  return { host, identity, html };
}

async function openBrowser(vscode, model, runId, ticket) {
  const target = snapshots.get(model)?.get(runId);
  if (!target || target.ticket !== ticket || target.expires < Date.now()) throw new PreviewError('Refresh this preview before opening it.');
  workspace(model, runId, target.workspaceId);
  const action = 'Open in browser';
  const answer = await vscode.window.showWarningMessage('Open this app in your browser?', {
    modal: true,
    detail: 'The app on local port ' + target.port + ' at ' + target.route +
      ' can run scripts, use browser sign-ins and navigate to other pages. Open it only if you trust the app.',
  }, action);
  if (answer !== action) return 'Kept the app inside Overseer.';
  const { host } = await verifiedPage(vscode, model, runId, target);
  if (snapshots.get(model)?.get(runId) !== target || target.expires < Date.now() || !vscode.workspace.isTrusted) {
    throw new PreviewError('This preview changed. Refresh it first.');
  }
  const url = 'http://' + (host === '::1' ? '[::1]' : host) + ':' + target.port + target.route;
  if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw new PreviewError('Your browser could not open the app.');
  return 'Opened in your browser.';
}

async function handlePreview(vscode, model, runId, message, reply) {
  const result = { type: 'appPreviewResult', runId, requestId: message.requestId };
  try {
    if (!vscode.workspace.isTrusted) throw new PreviewError('Trust this workspace to preview an app.');
    if (message.action === 'open') {
      const status = await openBrowser(vscode, model, runId, message.ticket);
      reply({ ...result, status });
      return;
    }
    if (message.action !== 'load') throw new PreviewError('Choose a page to preview.');
    const target = { ...address(message.port, message.route), workspaceId: message.workspaceId };
    const { html, identity } = await verifiedPage(vscode, model, runId, target);
    const ticket = randomUUID();
    if (!snapshots.has(model)) snapshots.set(model, new Map());
    const entries = snapshots.get(model);
    for (const [key, item] of entries) if (item.expires < Date.now()) entries.delete(key);
    entries.set(runId, { ...target, identity, ticket, expires: Date.now() + 5 * 60 * 1000 });
    reply({ ...result, html, ticket });
  } catch (error) {
    // Never put process details, a URL or a directory in a message sent back to the webview.
    reply({ ...result, error: error instanceof PreviewError ? error.message : UNAVAILABLE });
  }
}

module.exports = { handlePreview };
