// Both conversation scenarios use a real pointer click. Keep the selected
// answer stable if bringing the inline request into view makes both copies fit.
module.exports = `(() => {
  const row = document.querySelector('#conv .perm-card.pending .perm-actions');
  const actions = row?.hidden ? document.querySelector('#perm:not([hidden])') : row;
  const button = actions?.querySelector('[data-permission="allow"]');
  if (!button?.getClientRects().length || button.textContent !== 'Allow once') return null;
  button.focus({ preventScroll: true });
  return button;
})()`;
