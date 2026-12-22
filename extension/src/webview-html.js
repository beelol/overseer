// HTML shell for Overseer webviews: design tokens, base styles, codicons and shared scripts, with a
// strict Content-Security-Policy (no remote content, scripts by nonce only).
const vscode = require('vscode');
const os = require('os');
const { randomBytes } = require('crypto');

const SHARED_CSS = ['vendor/codicons/codicon.css', 'tokens.css', 'base.css'];
const SHARED_JS = ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js', 'notice-model.js', 'notice-card.js'];
const CHAT_JS = ['vendor/marked.umd.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'vendor/genui-validate.js', 'genui.js', 'markdown.js', 'plain-words.js', 'account-groups-text.js', 'account-tree.js', 'goal-text.js', 'landing-text.js', 'continuity-text.js', 'continuity.js', 'pending-requests.js', 'conversation-text.js', 'conversation.js', 'prompt-documents.js', 'prompt-tools.js', 'slash-menu.js', 'context-meter.js', 'app-preview.js', 'chat.js'];

function page(webview, extensionUri, { title, css = [], js = [], body = '', bodyAttrs = '', chat = false, script = '', agentFrames = false }) {
  const media = vscode.Uri.joinPath(extensionUri, 'media');
  const nonce = randomBytes(18).toString('base64');
  const asset = name => webview.asWebviewUri(vscode.Uri.joinPath(media, ...name.split('/'))).toString();
  const styles = [...SHARED_CSS, ...(chat ? ['chat.css', 'continuity.css', 'genui.css'] : []), ...css].map(f => `<link rel="stylesheet" href="${asset(f)}">`).join('');
  const scripts = [...SHARED_JS, ...(chat ? CHAT_JS : []), ...js].map(f => `<script nonce="${nonce}" src="${asset(f)}"></script>`).join('');
  const home = JSON.stringify(os.homedir());
  // How the Accounts tree lists providers (AC-310): every select drawn like it follows the same setting.
  const tree = vscode.workspace?.getConfiguration?.('overseer')?.get?.('accountsTree') === 'full' ? 'full' : 'short';
  if (!/data-accounts-tree=/.test(bodyAttrs)) bodyAttrs = `${bodyAttrs} data-accounts-tree="${tree}"`.trim();
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}${agentFrames ? " 'unsafe-inline'" : ''}; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';${agentFrames ? " frame-src 'self'; worker-src blob:;" : ''}">
${styles}<title>${title}</title></head><body ${bodyAttrs}>${body}
<script nonce="${nonce}">window.__overseerHome = ${home};</script>${scripts}${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`;
}

module.exports = { page, chatScripts: [...SHARED_JS, ...CHAT_JS], chatStyles: ['base.css', 'chat.css', 'continuity.css', 'genui.css'], localRoots: extensionUri => [vscode.Uri.joinPath(extensionUri, 'media')] };
