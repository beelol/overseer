// Account groups on the Mac (AC-308 to AC-317, docs/rfcs/account-groups.md): the Accounts view's
// group rows (switch, rename, delete when empty, add), moving an account by drag or by "Move to
// group", and the status bar's one-click switches ("Personal · Work off"). Everything is the
// daemon's: this file only asks it, and redraws from its state.
const vscode = require('vscode');
const Words = require('../media/account-groups-text.js');

const MIME = 'application/vnd.code.tree.overseer.accounts';

function groupsOf(model) { return model.state.account_groups || model.all?.account_groups || []; }

/** The default for new tasks (AC-326): asked once when the second group is made, in these
 *  words, and changeable later from the Accounts view's "New Tasks Can Use…". */
async function askNewTasks(client, after) {
  const answer = (await vscode.window.showQuickPick(Words.newTasksChoices().map(c => ({ label: c.label, detail: c.detail, value: c.value })), { title: 'New tasks can use' }))?.value;
  if (!answer) return;
  const value = answer === 'all_on' ? 'all_on' : 'start_group';
  await client.request('account_group.new_tasks.set', { value });
  await after();
}

/** Moving an account out of a group that is off makes it usable again: asked first (AC-324). */
async function confirmMove(from, to, name) {
  const words = Words.moveConfirm(from, to, name);
  if (!words) return true;
  return (await vscode.window.showWarningMessage(words.text, { modal: true }, words.yes)) === words.yes;
}

/** Drag an account row onto a group (or any row inside it) to move it there (AC-310). */
function dragController(client, model, after) {
  return {
    dragMimeTypes: [MIME],
    dropMimeTypes: [MIME],
    handleDrag(sources, data) {
      const ids = sources.filter(n => n.profile && n.account).map(n => n.account.id);
      if (ids.length) data.set(MIME, new vscode.DataTransferItem(JSON.stringify(ids)));
    },
    async handleDrop(target, data) {
      const group = target?.group || target?.inGroup;
      const raw = data.get(MIME); if (!group || !raw) return;
      const ids = JSON.parse(typeof raw.value === 'string' ? raw.value : await raw.asString());
      const groups = groupsOf(model);
      for (const id of ids) {
        const from = groups.find(g => (g.accounts || []).includes(id)) || groups.find(g => g.id === 'personal');
        if (from?.id === group.id) continue;
        if (!await confirmMove(from, group, (model.accounts || []).find(a => a.id === id)?.name || id)) continue;
        await client.request('account.move', { id, group_id: group.id });
      }
      await after();
    },
  };
}

/** The status bar's switches: one item per group, so one click turns that group on or off (AC-317). */
class GroupSwitches {
  constructor(client, model) {
    this.client = client; this.model = model; this.items = new Map();
  }
  update() {
    const groups = groupsOf(this.model);
    // One group alone needs no switch in the status bar until there is a second to choose from.
    const shown = groups.length > 1 ? groups : [];
    for (const [id, item] of this.items) if (!shown.some(g => g.id === id)) { item.dispose(); this.items.delete(id); }
    shown.forEach((g, i) => {
      let item = this.items.get(g.id);
      if (!item) { item = vscode.window.createStatusBarItem(`overseer.group.${g.id}`, vscode.StatusBarAlignment.Left, 47 - i / 100); item.name = `Account group ${g.name}`; this.items.set(g.id, item); }
      const s = Words.statusItem(g, i === 0);
      item.text = s.text; item.tooltip = s.tooltip;
      item.accessibilityInformation = { label: s.label, role: 'switch' };
      item.color = g.enabled ? undefined : new vscode.ThemeColor('disabledForeground');
      item.command = { command: 'overseer.toggleAccountGroup', title: s.tooltip, arguments: [g.id] };
      item.show();
    });
  }
  dispose() { for (const item of this.items.values()) item.dispose(); this.items.clear(); }
}

function activate({ context, client, model, accounts, refreshAccounts, guard }) {
  const after = async () => { await model.refresh(); await refreshAccounts?.(); accounts.refresh(); switches.update(); };
  const switches = new GroupSwitches(client, model);
  context.subscriptions.push(switches, model.onDidChange(() => switches.update()));
  switches.update();
  const set = async (id, enabled) => { await client.request('account_group.set_enabled', { id, enabled }); await after(); };
  const pickGroup = async (title, exclude) => {
    const groups = groupsOf(model).filter(g => g.id !== exclude);
    if (!groups.length) return undefined;
    return (await vscode.window.showQuickPick(groups.map(g => ({ label: g.name, description: g.enabled ? '' : 'off', g })), { title }))?.g;
  };
  const arg = async (node, title, fits = () => true) => node?.group || pickGroup(title).then(g => (g && fits(g) ? g : undefined));
  context.subscriptions.push(
    vscode.commands.registerCommand('overseer.toggleAccountGroup', guard(async id => {
      const g = groupsOf(model).find(x => x.id === (id?.group?.id || id)) || await pickGroup('Turn which group on or off?');
      if (g) await set(g.id, !g.enabled);
    })),
    vscode.commands.registerCommand('overseer.accountGroupOn', guard(async node => { const g = await arg(node, 'Turn which group on?'); if (g) await set(g.id, true); })),
    vscode.commands.registerCommand('overseer.accountGroupOff', guard(async node => { const g = await arg(node, 'Turn which group off?'); if (g) await set(g.id, false); })),
    vscode.commands.registerCommand('overseer.addAccountGroup', guard(async () => {
      const name = await vscode.window.showInputBox({ title: 'Add group', prompt: 'For example: Work', validateInput: v => Words.nameProblem(v, groupsOf(model)) });
      if (!name) return;
      await client.request('account_group.add', { name: name.trim() }); await after();
      // The second group's question (AC-326) is asked in Overseer's chat, once: the daemon says it
      // has not been answered, wherever the group was made (the Mac or the phone).
    })),
    vscode.commands.registerCommand('overseer.newTasksCanUse', guard(async () => askNewTasks(client, after))),
    vscode.commands.registerCommand('overseer.renameAccountGroup', guard(async node => {
      const g = await arg(node, 'Rename which group?'); if (!g) return;
      const name = await vscode.window.showInputBox({ title: `Rename ${g.name}`, value: g.name, validateInput: v => Words.nameProblem(v, groupsOf(model), g.id) });
      if (!name || name.trim() === g.name) return;
      await client.request('account_group.rename', { id: g.id, name: name.trim() }); await after();
    })),
    vscode.commands.registerCommand('overseer.deleteAccountGroup', guard(async node => {
      const g = await arg(node, 'Delete which group?', g => g.deletable); if (!g) return;
      if (!g.deletable) { vscode.window.showInformationMessage(Words.notDeletable(g)); return; }
      await client.request('account_group.delete', { id: g.id }); await after();
    })),
    // An account's own switch (AC-324): off, nothing runs on it, not even background reads.
    ...[['overseer.turnAccountOff', false], ['overseer.turnAccountOn', true]].map(([command, enabled]) => vscode.commands.registerCommand(command, guard(async node => {
      const id = node?.account?.id || node?.profile?.id; if (!id) return;
      await client.request('account.set_enabled', { id, enabled }); await after();
    }))),
    vscode.commands.registerCommand('overseer.moveAccountToGroup', guard(async node => {
      const id = node?.account?.id || node?.profile?.id; if (!id) return;
      const from = accounts.groupOf(id)?.id;
      const g = await pickGroup(`Move ${node.account?.name || node.profile?.name} to group`, from); if (!g) return;
      if (!await confirmMove(groupsOf(model).find(x => x.id === from), g, node.account?.name || node.profile?.name)) return;
      await client.request('account.move', { id, group_id: g.id }); await after();
    })),
  );
  return { switches, after };
}

/** Which group a new account goes into (AC-309): the row it was added from, else asked, Personal first. */
async function groupForNewAccount(model, node) {
  if (node?.inGroup) return node.inGroup.id;
  const groups = groupsOf(model);
  if (groups.length < 2) return 'personal';
  const ordered = [...groups.filter(g => g.id === 'personal'), ...groups.filter(g => g.id !== 'personal')];
  const pick = await vscode.window.showQuickPick(ordered.map(g => ({ label: g.name, description: g.enabled ? '' : 'off', id: g.id, picked: g.id === 'personal' })), { title: 'Add the account to which group?' });
  return pick?.id;
}

module.exports = { activate, dragController, groupForNewAccount, groupsOf, MIME };
