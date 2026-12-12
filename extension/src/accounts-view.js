// The Accounts side bar as the one accounts tree: a webview view that draws
// the same component an agent's switcher and the usage-limit card draw (media/account-tree.js),
// from the rows AccountsProvider builds out of the shared tree. Every group and every account has
// its own checkbox; each account keeps the native tree's menu (Sign In, Rename, Sign Out, Move to
// Group, Turn Off or On, Remove), and accounts move between groups by drag. The commands are the
// same ones the native tree ran, with the same node as their argument.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');
const AccountGroups = require('./account-groups');
const Plain = require('../media/plain-words.js');

class AccountsView {
  constructor({ context, client, model, accounts, after, log }) {
    Object.assign(this, { context, client, model, accounts, after, log });
    this.view = undefined;
    accounts.onDidChangeTreeData(() => this.push());
    vscode.workspace.onDidChangeConfiguration?.(e => { if (e.affectsConfiguration('overseer.accountsTree')) this.push(); });
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    view.webview.html = page(view.webview, this.context.extensionUri, { title: 'Accounts', css: ['accounts-view.css'], js: ['account-tree.js', 'accounts-view.js'],
      bodyAttrs: 'data-view="accounts"', body: '<main id="accounts" aria-label="Accounts"></main><p id="accounts-problem" role="status" hidden></p>' });
    view.onDidDispose(() => { if (this.view === view) this.view = undefined; });
    view.onDidChangeVisibility(() => { if (view.visible) this.push(); });
    // A failed action is said in the view itself, under the tree.
    view.webview.onDidReceiveMessage(m => this.receive(m).catch(error => { this.log?.('accounts view: ' + error.message); view.webview.postMessage({ type: 'problem', message: Plain.failure(error, 'That account change did not happen. Try again.') }); }));
  }

  push() {
    if (!this.view) return;
    let rows = [];
    try { rows = this.accounts.rows(); } catch (error) { this.log?.('accounts rows: ' + error.message); }
    this.view.webview.postMessage({ type: 'rows', rows });
  }

  async receive(m) {
    if (!m) return;
    if (m.type === 'ready') return this.push();
    // A webview's message is untrusted input (AC-333): it names a row and one of the actions below,
    // never a command's arguments; the node comes from the host's own rows. Changes need trust.
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change accounts.');
    const node = this.accounts.nodeOf(String(m.id || ''));
    if (m.type === 'check' && node) {
      if (node.group) await this.client.request('account_group.set_enabled', { id: node.group.id, enabled: !!m.checked });
      else if (node.account) await this.client.request('account.set_enabled', { id: node.account.id, enabled: !!m.checked });
      return this.after();
    }
    if (m.type === 'run') {
      const allowed = ['overseer.signIn', 'overseer.renameProfile', 'overseer.signOut', 'overseer.moveAccountToGroup', 'overseer.turnAccountOff', 'overseer.turnAccountOn',
        'overseer.removeAccount', 'overseer.addProfile', 'overseer.renameAccountGroup', 'overseer.deleteAccountGroup', 'overseer.addAccountGroup', 'overseer.retryToolInstall'];
      if (!allowed.includes(m.command)) throw new Error('Unsupported accounts command.');
      const arg = node ? (node.group && !node.inGroup ? { ...node, inGroup: m.command === 'overseer.addProfile' ? node.group : undefined } : node) : undefined;
      return vscode.commands.executeCommand(m.command, arg);
    }
    if (m.type === 'drop') {
      const from = this.accounts.nodeOf(String(m.from || ''));
      const to = node?.group || node?.inGroup;
      if (!from?.account || !to) return;
      const groups = AccountGroups.groupsOf(this.model);
      const was = groups.find(g => (g.accounts || []).includes(from.account.id)) || groups.find(g => g.id === 'personal');
      if (was?.id === to.id) return;
      const Words = require('../media/account-groups-text.js');
      const words = Words.moveConfirm(was, to, from.account.name);
      if (words && (await vscode.window.showWarningMessage(words.text, { modal: true }, words.yes)) !== words.yes) return;
      await this.client.request('account.move', { id: from.account.id, group_id: to.id });
      return this.after();
    }
  }
}

module.exports = { AccountsView };
