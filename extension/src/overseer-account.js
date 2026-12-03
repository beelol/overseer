const { firstChoice, usesApiKey } = require('../media/account-groups-text.js');

/** The exact account Talk to Overseer should use.
 *
 * A saved account wins while it still belongs to the selected harness. If it was
 * removed (or the harness was changed in Settings), fall back deterministically:
 * the harness's Mac login, then another signed-in account, then any remaining
 * account so the UI can explain that it needs sign-in. An account that uses an API
 * key is billed per use: it is used only when it was saved as the choice.
 */
function resolveOverseerAccount(accounts, configuredId, harness) {
  const compatible = (accounts || []).filter(a => a && (a.harness === harness || a.harnesses?.includes(harness)));
  const configured = compatible.find(a => a.id === configuredId);
  if (configured) return configured;

  const macLogin = compatible.find(a => a.id === `system-${harness}` && !usesApiKey(a));
  return macLogin || firstChoice(compatible);
}

module.exports = { resolveOverseerAccount };
