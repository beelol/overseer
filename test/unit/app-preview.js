// Standalone Mac app. The test owns the only servers it asks the preview to inspect.
const assert = require('node:assert/strict');
const http = require('node:http');
const { handlePreview } = require('../../extension/src/app-preview');

async function main() {
  let confirm = false, promptCount = 0, workspace = process.cwd(), archived = false;
  const opened = [], requests = [];
  const vscode = {
    workspace: { isTrusted: true },
    window: { async showWarningMessage(_message, options, action) {
      promptCount++;
      assert(options.modal && /scripts/.test(options.detail) && /sign-ins/.test(options.detail));
      return confirm ? action : undefined;
    } },
    env: { openExternal: async url => { opened.push(url); return true; } },
    Uri: { parse: url => url },
  };
  const model = {
    run: id => ({ id, workspace_id: id, task_id: id }), task: () => ({ archived_ms: archived ? 1 : null }),
    workspace: id => ({ path: id === 'crm' ? workspace : __dirname }),
  };
  const send = async (message, id = 'crm') => {
    let reply;
    await handlePreview(vscode, model, id, { workspaceId: id, action: 'load', requestId: 'one', ...message }, m => { reply = m; });
    assert.equal(reply.runId, id);
    assert.equal(reply.requestId, 'one');
    assert(!reply.error?.includes(process.cwd()));
    return reply;
  };
  for (const port of [22, 0, '3333', 3.1, 65536, NaN, null]) assert((await send({ port, route: '/' })).error);
  for (const route of ['https://example.invalid', '//another', '///', '/.env', '/..', '/%2e%2E', '/a\\b', '/path?secret', '/path#part', '/a//b', '/a\r\n', '/' + 'a'.repeat(256)]) {
    assert((await send({ port: 3030, route })).error?.includes('path'), route);
  }
  assert((await send({ action: 'open', ticket: 'forged' })).error);
  vscode.workspace.isTrusted = false;
  assert.match((await send({ port: 3030, route: '/' })).error, /Trust/);
  vscode.workspace.isTrusted = true;
  assert.equal(promptCount, 0);
  console.log('PASS preview rejects links, unsafe paths, ports, forged opens and untrusted workspaces');
  if (process.platform !== 'darwin') return;

  const server = http.createServer((req, res) => {
    requests.push({ path: req.url, headers: req.headers });
    if (req.url === '/move') return res.writeHead(302, { Location: '/other' }).end();
    if (req.url === '/api') return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'sample=yes' });
    res.end(req.url === '/huge' ? 'x'.repeat(1024 * 1024 + 1) : '<h1>CRM</h1>');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const target = { port: server.address().port, route: '/contacts' };
  try {
    assert.match((await send(target, 'other')).error, /another folder/);
    assert.match((await send({ ...target, workspaceId: 'other' })).error, /current workspace/);
    archived = true;
    assert.match((await send(target)).error, /current workspace/);
    archived = false;
    assert.equal(requests.length, 0);
    assert.match((await send({ ...target, route: '/move' })).error, /Redirects/);
    assert.equal(requests.length, 1);
    assert.match((await send({ ...target, route: '/api' })).error, /HTML/);
    assert.match((await send({ ...target, route: '/huge' })).error, /too large/);
    const { html, ticket } = await send(target);
    assert.equal(html, '<h1>CRM</h1>');
    const open = { action: 'open', ticket, port: 4040, route: '/other' };
    assert((await send(open, 'other')).error);
    assert.equal(promptCount, 0);
    assert((await send(open)).status);
    assert.equal(opened.length, 0);
    assert.equal(promptCount, 1);
    confirm = true;
    assert((await send(open)).status);
    assert.deepEqual(opened, ['http://127.0.0.1:' + target.port + '/contacts']);
    assert.deepEqual(requests.map(r => r.path), ['/move', '/api', '/huge', '/contacts', '/contacts']);
    assert(requests.every(r => !r.headers.cookie && !r.headers.authorization && !r.headers.referer));
    workspace = __dirname;
    assert((await send(open)).error, 'a changed worktree cannot reuse the approval');
    assert.equal(opened.length, 1);
    workspace = process.cwd();
    await send(target);
    assert((await send(open)).error, 'refresh invalidates the old browser action');
    console.log('PASS real loopback server, workspace binding, response limits, cookies and explicit browser consent');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert((await send(target)).error, 'a stopped dev server fails safely');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
