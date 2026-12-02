// Capture host messages and theme inputs, never rendered HTML or precomputed layout.
const fs = require('fs'), path = require('path'), vm = require('vm');
const ORIGIN = 'https://overseer-presentation.invalid/';
const escapeAttribute = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
// Run only the shipped HTML construction block with its real input identity.
function agentShell(extensionRoot, attrs) {
  const vscode = { Uri: { joinPath: (base, ...parts) => String(base).replace(/\/$/, '') + '/' + parts.join('/') } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(extensionRoot, 'src/webview-html.js'), 'utf8'), {
    require: name => name === 'vscode' ? vscode : require(name), module, exports: module.exports,
  });
  const panelFile = path.join(extensionRoot, 'branch-diff/review/panel.js');
  const panelRequire = require('module').createRequire(panelFile);
  const source = fs.readFileSync(panelFile, 'utf8');
  const assignment = source.indexOf('panel.webview.html = `<!doctype');
  const begin = source.lastIndexOf('    const nonce =', assignment);
  const end = source.indexOf('\n    if (waitForComparison)', assignment);
  if (assignment < 0 || begin < 0 || end < 0) throw Error('Shipped Agent HTML block unavailable');
  const panel = { webview: { cspSource: ORIGIN.slice(0, -1), asWebviewUri: value => value } };
  const host = { view: () => attrs.view || 'audit', chatState: () => ({}) };
  const owner = { host, presentations: { get: () => ({}) }, presentationIdentity: () => ({}) };
  const context = { panel, vscode, escapeAttribute, randomBytes: require('crypto').randomBytes,
    assets: ORIGIN + 'branch-diff/dist', media: ORIGIN + 'media', tokens: ORIGIN + 'media/tokens.css', codicons: ORIGIN + 'media/vendor/codicons',
    session: { overseer: { runId: attrs.runId }, repo: { rootUri: { toString: () => attrs.repository } }, mode: attrs.mode, target: attrs.target },
    require: name => name === '../../src/webview-html' ? module.exports : panelRequire(name), owner,
  };
  vm.runInNewContext(`(function(){${source.slice(begin, end)}}).call(owner)`, context, { timeout: 1000 });
  return panel.webview.html;
}
function dashboardShell(extensionRoot, attrs) {
  const vscode = { Uri: { joinPath: (base, ...parts) => String(base).replace(/\/$/, '') + '/' + parts.join('/') } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(extensionRoot, 'src/webview-html.js'), 'utf8'), {require: name => name === 'vscode' ? vscode : require(name), module, exports: module.exports});
  const dashboardFile = path.join(extensionRoot, 'src/command-center.js');
  const dashboardRequire = require('module').createRequire(dashboardFile);
  const source = fs.readFileSync(dashboardFile, 'utf8');
  const assignment = source.indexOf('panel.webview.html = page(');
  const begin = source.lastIndexOf('    const layer =', assignment), end = source.indexOf('\n', assignment);
  if (assignment < 0 || begin < 0 || end < 0) throw Error('Shipped dashboard HTML assignment unavailable');
  const panel = { webview: { cspSource: ORIGIN.slice(0,-1), asWebviewUri: value => value } };
  const owner = { context: { extensionUri: ORIGIN.slice(0,-1) }, gridOnly: attrs?.gridOnly === true };
  vm.runInNewContext(`(function(){${source.slice(begin,end)}}).call(owner)`, {panel,owner,vscode,page:module.exports.page,require:dashboardRequire}, {timeout:1000});
  return panel.webview.html;
}
async function observe(frame) {
  await frame.eval(`(() => {
    window.__presentationMessages = [];
    window.addEventListener('message', event => {
      if (['state','mode','composerData','overseer','voice','activity','headAgent','snapshot','agentChatData','composerTarget','selected','dashboard','aside'].includes(event.data?.type))
        window.__presentationMessages.push(event.data);
    });
  })()`);
}
async function inputs(frame) {
  return frame.eval(`(() => {
    const css = getComputedStyle(document.documentElement), variables = {};
    for (const name of css) if (name.startsWith('--vscode-')) variables[name] = css.getPropertyValue(name);
    return { width: innerWidth, height: innerHeight, className: document.body.className,
      attrs: {...document.body.dataset}, variables };
  })()`);
}
module.exports = { ORIGIN, agentShell, dashboardShell, observe, inputs };
