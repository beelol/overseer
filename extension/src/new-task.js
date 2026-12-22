// New Task form (AC-47): every option on one page (the dashboard's composer covers the common
// case). Uses the shared launcher, so both start tasks the same way and share remembered defaults.
const vscode = require('vscode');
const { webviewCommand } = require('./webview-commands');
const { page, localRoots } = require('./webview-html');

const LABELS = { pi: 'Pi · Local', codex: 'Codex', 'codex-app': 'Codex', claude: 'Claude Code', opencode: 'OpenCode', 'opencode-serve': 'Local model', antigravity: 'Antigravity', generic: 'Program' };

class NewTaskPanel {
  constructor(context, client, model, { selectRun, launcher }) {
    this.context = context; this.client = client; this.model = model;
    this.selectRun = selectRun; this.launcher = launcher;
  }

  async open() {
    // The full form is a window of its own (closing it, Cancel or Start is the way back).
    // A form restored with its window after a reload is that window: shown again, never a second one.
    if (this.panel && !this.windows.openTools?.().includes('new-agent')) { try { this.panel.reveal(this.panel.viewColumn, false); return; } catch { this.panel = undefined; } }
    await this.windows.openTool('new-agent', 'New Agent', column => { const panel = vscode.window.createWebviewPanel('overseer.newTask', 'New Agent', { viewColumn: column, preserveFocus: false }, { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri), retainContextWhenHidden: true }); this.attach(panel); return panel; });
  }

  async deserializeWebviewPanel(panel) { this.attach(panel); }

  attach(panel) {
    this.panel = panel;
    panel.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    const owner = require('./standalone').standalonePresentationOwner(this.context);
    panel.webview.html = page(panel.webview, this.context.extensionUri, { bodyAttrs: owner ? `data-standalone-owner='${owner}' data-tool='new-agent'` : '', title: 'New Agent', css: ['new-task.css', 'continuity.css'], js: ['continuity-text.js', 'continuity.js', 'prompt-tools.js', 'new-task.js'], body: `
<main class="form" data-audit-view="new-task">
<header class="form-head"><h1>New agent</h1><button id="close-form" class="icon-btn" type="button" aria-label="Close full form" title="Close full form"><span class="codicon codicon-close" aria-hidden="true"></span></button></header>
<div id="error" class="error" role="alert" hidden></div>
<section><label for="prompt" class="sec">Task</label><textarea id="prompt" placeholder="Describe the task" aria-describedby="prompt-help"></textarea><div id="prompt-help" class="help">⌘⏎ starts</div></section>
<section><h2 id="repos-h" class="sec">Repository</h2><div id="repos" class="tiles" aria-labelledby="repos-h"></div></section>
<section><h2 id="harnesses-h" class="sec">Agent</h2><div id="harnesses" class="tiles" aria-labelledby="harnesses-h"></div></section>
<section id="auto-preference" hidden><label for="preferred-harness" class="sec">Preferred agent (optional)</label><select id="preferred-harness"><option value="">Any eligible agent</option><option value="codex-app">Prefer Codex</option><option value="claude">Prefer Claude Code</option><option value="opencode">Prefer OpenCode</option></select><p class="help">Auto can choose another eligible agent when the preferred one cannot do this work.</p></section>
<section id="account-section"><h2 id="accounts-h" class="sec">Account</h2><div id="accounts" class="tiles" aria-labelledby="accounts-h"></div>
<p id="no-accounts" class="empty" hidden>No account for this agent yet. Add one from Accounts.</p></section>
<section id="model-wrap" class="row" hidden>
<div><label for="model">Model</label><select id="model"></select></div>
<div id="custom-wrap" hidden><label for="custom-model">Custom model</label><input id="custom-model" placeholder="Model ID" spellcheck="false"></div>
<div id="effort-wrap" hidden><label for="effort">Reasoning effort</label><select id="effort"></select></div>
</section>
<section id="local-section" hidden><h2 id="local-h" class="sec">Local model</h2><div id="local-models" class="tiles" aria-labelledby="local-h"></div>
<p id="local-why" class="empty" hidden></p></section>
<section id="pi-options" class="row" hidden>
<div><label for="pi-mode">Pi permissions</label><select id="pi-mode">
<option value="manual">Ask before each edit</option><option value="plan">Read only</option>
</select></div><p class="empty">Local files only. Shell commands are off.</p></section>
<section id="generic-section" hidden><h2 class="sec">Program</h2><div class="row"><div><label for="program">Executable</label><input id="program" placeholder="/absolute/path/to/program"></div>
<div><label for="args">Arguments (JSON)</label><input id="args" value="[]"></div></div></section>
<section><h2 id="modes-h" class="sec">Workspace</h2><div id="modes" class="tiles" aria-labelledby="modes-h"></div>
<div id="ref-row" class="row ref-row"><div><label for="ref">Start from</label><select id="ref"></select></div></div></section>
<section id="approval-section" hidden><h2 id="approvals-h" class="sec">Approvals</h2><div id="approvals" class="tiles" aria-labelledby="approvals-h"></div></section>
<div class="actions"><button id="start" class="btn primary">Start agent</button><span id="start-why" class="why" role="status"></span></div>
</main>` });
    let accountKey;
    const accountSubscription = this.model.onDidChange(() => {
      if (this.panel !== panel) return;
      const accounts = this.launcher.accounts(), trusted = vscode.workspace.isTrusted;
      const key = JSON.stringify([accounts, trusted]);
      if (key === accountKey) return;
      accountKey = key;
      panel.webview.postMessage({ type: 'accountCatalog', accounts, trusted });
    });
    panel.onDidDispose(() => { accountSubscription.dispose(); if (this.panel === panel) this.panel = undefined; });
    panel.webview.onDidReceiveMessage(m => this.receive(m).catch(error => panel.webview.postMessage({ type: 'error', message: require('../media/plain-words.js').failure(error), ...(m.type === 'composerAutoAccount' ? { accountId: m.id } : {}) })));
  }

  async receive(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'close') {
      this.panel?.dispose();
      return;
    }
    if (m.type === 'command') {
      const { command, args } = webviewCommand(m, { trusted: vscode.workspace.isTrusted, allowed: ['overseer.addProfile', 'overseer.continuity.act'] });
      await vscode.commands.executeCommand(command, ...args);
      return;
    }
    if (m.type === 'composerAutoAccount') {
      await this.launcher.setAutoAccount(m.id, m.allowed);
      return;
    }
    if (m.type === 'ready') {
      const d = await this.launcher.data();
      this.panel.webview.postMessage({ type: 'data', data: { ...d, harnesses: d.harnesses.map(h => ({ ...h, label: LABELS[h.harness] || h.harness })) } });
    } else if (m.type === 'branches') {
      const b = await this.launcher.branches(m.repo);
      this.panel.webview.postMessage({ type: 'branches', repo: m.repo, info: { branches: b.list, head: b.head } });
    } else if (m.type === 'browse') {
      const repo = await this.launcher.browse();
      if (repo) this.panel.webview.postMessage({ type: 'repoAdded', repo });
    } else if (m.type === 'start') {
      const form = m.form || {};
      // An account can disappear between the last refresh and clicking Start.
      if (form.routing !== 'auto' && !['generic', 'opencode-serve', 'pi'].includes(form.harness)) {
        const account = this.launcher.accounts().find(a => a.id === form.account && a.harnesses?.includes(form.harness));
        if (!account?.signedIn || account.unusable) throw new Error('Choose an available signed-in account before starting.');
      }
      const runId = await this.launcher.start(form);
      if (!runId) return;
      this.panel?.webview.postMessage({ type: 'started' });
      this.panel?.dispose();
      await this.selectRun(runId, { follow: vscode.workspace.getConfiguration('overseer').get('followNewRuns', true) });
    }
  }
}

module.exports = { NewTaskPanel };
