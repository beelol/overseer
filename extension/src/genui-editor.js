// The view editor: a JSON editor beside a live preview of the view it draws (media/genui.js), with
// what is wrong listed by path. Opens on its own (Overseer: View Editor) or from a drawn view's Edit
// button, holding that view's JSON. In the standalone app it is its own window.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');

class GenUiEditor {
  constructor({ context }) { this.context = context; }
  async open(json) {
    const text = typeof json === 'string' && json.trim() ? json : undefined;
    const create = column => {
      const panel = vscode.window.createWebviewPanel('overseer.genui', 'View editor', { viewColumn: column ?? vscode.ViewColumn.Active, preserveFocus: false },
        { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri), retainContextWhenHidden: true });
      this.panel = panel; panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
      panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'View editor', css: ['genui.css', 'genui-editor.css'], js: ['vendor/genui-validate.js', 'genui.js', 'genui-editor.js'],
        bodyAttrs: "data-tool='genui'", body: '<main id="genui-editor" aria-label="View editor"></main>' });
      panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
      panel.webview.onDidReceiveMessage(m => { if (m?.type === 'copy') vscode.env.clipboard.writeText(String(m.text || '')); if (m?.type === 'ready' && this.pending !== undefined) { panel.webview.postMessage({ type: 'load', text: this.pending }); this.pending = undefined; } });
      return panel;
    };
    this.pending = text;
    if (this.panel) { this.panel.reveal(); if (text !== undefined) { this.panel.webview.postMessage({ type: 'load', text }); this.pending = undefined; } return; }
    if (this.windows) await this.windows.openTool('genui', 'View editor', create); else create();
  }
}
module.exports = { GenUiEditor };
