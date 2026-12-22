/** The exact account Talk to Overseer should use.
 *
 * A saved account wins while it still belongs to the selected harness. If it was
 * removed (or the harness was changed in Settings), fall back deterministically:
 * the harness's Mac login, then another signed-in account, then any remaining
 * account so the UI can explain that it needs sign-in.
 */
function resolveOverseerAccount(accounts, configuredId, harness) {
  const compatible = (accounts || []).filter(a => a && (a.harness === harness || a.harnesses?.includes(harness)));
  const configured = compatible.find(a => a.id === configuredId);
  if (configured) return configured;
  return compatible.find(a => a.id === `system-${harness}`)
    || compatible.find(a => a.signedIn)
    || compatible[0];
}

/** Only identifiers cross the view boundary. The daemon checks them again
 * under its turn lock in case a different window changed the shared choice. */
function chatDestination(manual, account, config) {
  return {
    account: manual?.account || account?.id || '',
    harness: manual?.harness || config.get('chat.harness', 'claude'),
    model: manual?.model ?? config.get('chat.model', ''),
  };
}

function chatRoute(current, expected) {
  const { account, harness, model } = current;
  if (expected && (expected.account !== account || expected.harness !== harness || expected.model !== model)) {
    throw new Error('The destination changed. Check the account and model before sending again.');
  }
  return { expected_route: current, harness, ...(account ? { profile_id: account } : {}), ...(model ? { model } : {}) };
}

module.exports = { resolveOverseerAccount, chatDestination, chatRoute };
