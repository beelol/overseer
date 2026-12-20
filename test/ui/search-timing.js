// The search box's latency, from the owner's keystroke to the Hierarchy showing the result. The box
// is the workbench's (quick input); the Hierarchy is Overseer's own list, a webview view, so each
// side notes its own moment on the one wall clock (performance.timeOrigin + performance.now()) and
// the scenario subtracts them, rather than charging the measure for DevTools round trips.
//
// input(query): runs in the workbench; notes when the box's text first becomes `query` by a trusted
// keystroke. rows(want, gone): runs in the Hierarchy's page; notes when its rows show `want` and not
// `gone`. Each leaves its reading on window.__overseerSearchTiming.
function input(query) {
  window.__overseerSearchTiming?.stop?.();
  const state = window.__overseerSearchTiming = { inputSeen: false, inputAt: null, stop };
  function stop() { document.removeEventListener('input', seen, true); }
  function seen(event) {
    if (state.inputSeen || !event.isTrusted || !event.target?.matches('.quick-input-widget input') || event.target.value !== query) return;
    state.inputSeen = true; state.inputAt = performance.timeOrigin + performance.now(); stop();
  }
  document.addEventListener('input', seen, true);
  return true;
}
function rows(want, gone) {
  window.__overseerSearchTiming?.stop?.();
  const state = window.__overseerSearchTiming = { shownAt: null, shown: [], stop };
  const labels = () => [...document.querySelectorAll('.alist-row')].map(r => r.dataset.label).filter(Boolean);
  function stop() { observer.disconnect(); }
  function check() {
    if (state.shownAt !== null) return;
    const shown = labels();
    if (!shown.includes(want) || shown.includes(gone)) return;
    state.shownAt = performance.timeOrigin + performance.now(); state.shown = shown; stop();
  }
  const observer = new MutationObserver(check);
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  return true;
}
module.exports = { input, rows };
