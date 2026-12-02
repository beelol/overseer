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

module.exports = { resolveOverseerAccount };
