// Runs in the native workbench. Measure input -> rendered rows there, rather
// than charging the assertion for a later DevTools response on the test host.
module.exports = function observeSearchTiming(query) {
  window.__overseerSearchTiming?.stop?.();
  let inputMs = null, elapsedMs = null, shown = [];
  const labels = () => {
    const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
    return [...(pane?.querySelectorAll('.monaco-list-row') || [])].filter(r => r.offsetParent)
      .map(r => r.querySelector('.label-name')?.textContent.trim()).filter(Boolean);
  };
  const state = window.__overseerSearchTiming = { inputSeen: false, elapsedMs: null, shown: [], stop };
  function stop() { observer.disconnect(); document.removeEventListener('input', input, true); }
  function check() {
    if (inputMs === null || elapsedMs !== null) return;
    shown = labels();
    if (!shown.includes('Beta docs') || shown.includes('Alpha refactor')) return;
    elapsedMs = performance.now() - inputMs;
    Object.assign(state, { elapsedMs, shown }); stop();
  }
  function input(event) {
    if (inputMs !== null || !event.isTrusted || !event.target?.matches('.quick-input-widget input') || event.target.value !== query) return;
    inputMs = performance.now(); state.inputSeen = true; check();
  }
  const observer = new MutationObserver(check);
  document.addEventListener('input', input, true);
  observer.observe(document.body, {subtree:true, childList:true, characterData:true, attributes:true});
  return true;
};
