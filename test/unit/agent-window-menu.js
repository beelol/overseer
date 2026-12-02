// Assert the effective JSON menu, so duplicate keys cannot silently hide actions.
const assert = require('assert');
const manifest = require('../../extension/package.json');
const menu = manifest.contributes.menus['editor/title'];
for (const [command, when] of [
  // The standalone app's pop-out buttons live inside Overseer's own views.
  ['overseer.popOutReview', "activeWebviewPanelId == 'overseer.review' && !isAuxiliaryWindow && !overseer.standalone"],
  ['overseer.returnReview', "activeWebviewPanelId == 'overseer.review' && isAuxiliaryWindow && !overseer.standalone"],
]) {
  const entries = menu.filter(entry => entry.command === command);
  assert.equal(entries.length, 1, `${command} must survive JSON parsing exactly once`);
  assert.match(manifest.contributes.commands.find(entry => entry.command === command).title, /Agent/, 'window actions use the current Agent name');
  assert.equal(entries[0].when, when, 'main and floating windows retain their exact visibility guards');
}
for (const command of ['overseer.appliedMods', 'overseer.head.toggleManualEdit', 'overseer.head.diffsOnly', 'overseer.backToOverseer', 'overseer.head.follow', 'overseer.head.manualEdit']) {
  assert(menu.some(entry => entry.command === command), `existing action ${command} remains`);
}
console.log('Effective Agent window actions coexist with existing editor title actions PASS');
