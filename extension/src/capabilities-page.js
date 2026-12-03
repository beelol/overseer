// Show Harness Capabilities: what each agent tool can do, as this Overseer reports it. A read-only
// page in a window of its own, so it never covers the main window and never asks to be saved.
const vscode = require('vscode');

const SCHEME = 'overseer-capabilities';
const PAGE = vscode.Uri.parse(`${SCHEME}:/Harness capabilities.md`);

const NOT_INTEGRATED = `## Not integrated

- **Devin**: skipped — no account-login CLI path without API keys/personal access tokens was available.
`;

function harnessSection(harness) {
  const installed = harness.installed ? 'installed' : 'not installed';
  const capabilities = Object.entries(harness.capabilities)
    .map(([name, value]) => `- **${name}**: ${value}`)
    .join('\n');

  return `## ${harness.harness} ${harness.version || ''}

Executable: \`${harness.program || 'n/a'}\` (${installed})

${capabilities}`;
}

function pageText(harnesses) {
  const title = '# Harness capabilities (reported by this Overseer build)';
  const sections = harnesses.map(harnessSection);

  return [title, ...sections, NOT_INTEGRATED].join('\n\n');
}

class CapabilitiesPage {
  constructor(context, openWindow) {
    this.openWindow = openWindow;
    this.text = '';
    this.changed = new vscode.EventEmitter();

    const provider = {
      onDidChange: this.changed.event,
      provideTextDocumentContent: () => this.text,
    };

    context.subscriptions.push(this.changed, vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));
  }

  async show(harnesses) {
    this.text = pageText(harnesses);
    this.changed.fire(PAGE);

    await this.openWindow(PAGE);
  }
}

module.exports = { CapabilitiesPage, pageText };
