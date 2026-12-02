// Development only: when Overseer runs from a source folder (--extensionDevelopmentPath), reload the
// window shortly after its own code, webview assets or review bundle change, so edits show up live.
// Packaged installs never load this (extensionMode is Production there).
const fs = require('fs'), path = require('path');
function start(vscode, context, log) {
  if (context.extensionMode !== vscode.ExtensionMode.Development) return;
  const root = context.extensionPath, dirs = ['src', 'media', 'themes', 'branch-diff/dist', 'design'].map(d => path.join(root, d)).filter(d => fs.existsSync(d));
  let timer;
  const reload = file => {
    clearTimeout(timer);
    timer = setTimeout(() => { log?.info?.(`dev reload: ${file} changed`); vscode.commands.executeCommand('workbench.action.reloadWindow'); }, 600);
  };
  for (const dir of dirs) {
    try {
      const w = fs.watch(dir, { recursive: true }, (_e, f) => { if (f && !/(^|\/)\.|~$|\.swp$/.test(f)) reload(path.join(path.basename(dir), f)); });
      context.subscriptions.push({ dispose: () => w.close() });
    } catch (e) { log?.warn?.(`dev reload: cannot watch ${dir}: ${e.message}`); }
  }
  log?.info?.(`dev reload: watching ${dirs.length} folders`);
}
module.exports = { start };
