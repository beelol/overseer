// The local setup command never launches a model. It checks what the daemon
// can use now, then asks before changing the two manual destinations.
const { enabled } = require('./features');
const { gib } = require('../media/continuity-text');
const PROFILE = 'local-ollama';
const HARNESS = 'opencode-serve';
const PULL = 'ollama pull qwen3.5:4b';

function choices(local, harness, account, automatic) {
  if (!harness?.installed) {
    return [{ label: 'Install OpenCode', detail: 'Overseer uses OpenCode to talk to Ollama. Check its installation in Accounts.', action: 'accounts' }];
  }
  if (!local.ollama?.running) {
    if (!local.ollama?.installed) {
      return [{ label: 'Install Ollama', description: 'Open download page', detail: 'Install the Ollama app while online, open it, then check again.', action: 'download' }];
    }
    return [{ label: 'Start Ollama', description: 'Copy command', detail: 'Open Ollama or run ollama serve in a terminal. Then check again.', action: 'serve' }];
  }
  if (account?.unusable || account?.enabled === false) {
    return [{ label: 'Open Accounts', detail: 'Enable Local models and its group before selecting a model.', action: 'accounts' }];
  }
  const installed = (local.models || []).filter(m => m.installed && typeof m.tag === 'string'
    && m.tag.length && !/cloud|[\s\x00-\x1f\x7f]/i.test(m.tag));
  const usable = installed.filter(m => m.tools === true && m.fit?.status === 'fits' && m.verified !== 'failed');
  if (!usable.length) {
    let detail = 'Install a tool-calling model while online. Run this in a terminal, then check again.';
    if (installed.length && !installed.some(m => m.tools)) detail = 'The installed models lack tool calling. Try a model that supports tools.';
    if (installed.some(m => m.tools && m.fit?.status !== 'fits')) {
      detail = 'The current memory check did not pass. Close unused apps or choose a smaller model.';
    }
    if (installed.some(m => m.tools && m.verified === 'failed')) detail = 'An installed model failed its tool check. Try a different model.';
    return [{ label: 'Copy download command', description: PULL, detail, action: 'copy' }];
  }
  if (automatic) {
    return [{ label: 'Switch to manual routing', detail: 'Auto may pick a cloud account. Switch it off before choosing a local default.', action: 'manual' }];
  }
  return usable.sort((a, b) => a.fit.bytes - b.fit.bytes).map(m => ({
    label: m.tag, description: `${gib(m.fit.bytes)} GiB · ${m.fit.measured ? 'measured' : 'estimated'}`,
    detail: m.verified === 'passed' ? 'Installed with tool calling and enough memory.' :
      'Installed and fits in memory. Tool calling is advertised but has no verified catalog result.',
    action: 'choose', tag: m.tag
  }));
}

async function setupLocal({ client, model, launcher, center, continuity, vscode }) {
  const { window, commands, workspace, env } = vscode;
  const preferences = model.clientPreferences;
  async function inspect() {
    if (!workspace.isTrusted) throw Error('Trust this workspace before choosing local models.');
    if (!preferences?.supported) throw Error('Connect to an up-to-date Overseer daemon and try again.');
    const [local, harnesses, auto] = await Promise.all([
      client.request('local.models'), client.request('harness.list'), client.request('auto.mode.get')
    ]);
    const harness = harnesses.find(h => h.harness === HARNESS);
    const account = launcher.accounts().find(a => a.id === PROFILE);
    const automatic = enabled(vscode, 'autoRouting') && auto.enabled && launcher.defaults().routing === 'auto';
    return choices(local, harness, account, automatic);
  }

  // Refresh only on an explicit action. No background prompts or downloads.
  for (;;) {
    const rows = await inspect();
    const ready = rows.some(row => row.action === 'choose');
    const selected = await window.showQuickPick([
      ...rows,
      { label: '$(refresh) Check again', action: 'refresh' },
      { label: '$(server) All local models', description: 'Memory and downloads', action: 'models' }
    ], { title: 'Set up local models', placeHolder: ready
      ? 'Choose a local model for Overseer and new agents. No sign-in needed.'
      : 'Complete local setup. No paid account needed.' });
    if (!selected) return;
    switch (selected.action) {
      case 'models': return commands.executeCommand('overseer.continuity.localModels');
      case 'accounts': return commands.executeCommand('overseer.accounts.focus');
      case 'download': return env.openExternal(vscode.Uri.parse('https://ollama.com/download'));
      case 'copy': return env.clipboard.writeText(PULL);
      case 'serve': return env.clipboard.writeText('ollama serve');
      case 'refresh': continue;
      case 'manual': {
        const picked = await window.showQuickPick([
          { label: 'Keep Auto routing' },
          { label: 'Switch to manual', confirm: true, detail: 'Turn off Auto routing in the daemon and this editor, then choose a local model.' }
        ], { title: 'Turn off Auto routing?' });
        if (!picked?.confirm) return;
        await launcher.setAutoRouting(false);
        await launcher.saveDefaults({ routing: 'manual' });
        await center.pushComposerData({ changed: true });
        continue;
      }
      case 'choose': {
        const detail = 'Switching accounts starts a new chat and keeps the old one.';
        const picked = await window.showQuickPick([
          { label: 'Use and open Overseer', target: 'overseer', detail },
          { label: 'Use and open New Agent', target: 'agent', detail },
          { label: 'Keep current settings' }
        ], { title: `Use ${selected.tag} locally?`, placeHolder: 'For Overseer and new manual agents. Existing agents keep their settings.' });
        if (!picked?.target) return;
        // The model, available memory or owner settings may change during review.
        const latest = await inspect();
        if (!latest.some(row => row.action === 'choose' && row.tag === selected.tag)) continue;
        const choice = { account: PROFILE, harness: HARNESS, model: 'ollama/' + selected.tag };
        const efforts = preferences.manual?.efforts;
        await preferences.set({ manual: efforts ? { ...choice, efforts } : choice, agent_manual: choice });
        await continuity.refresh();
        await center.pushComposerData({ changed: true });
        if (picked.target === 'agent') return commands.executeCommand('overseer.newAgent');
        await commands.executeCommand('overseer.openCenter');
        center.composerTarget('overseer');
        return;
      }
    }
  }
}

module.exports = { setupLocal };
