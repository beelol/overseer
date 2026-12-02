// An explicit view request keeps the focus it asked for (AC-79). Pure: no `vscode` here, so
// test/unit/focus-hold.js runs under plain Node.
//
// VS Code learns that a webview has focus by polling inside the webview every 250 ms
// (webview/browser/pre/index.html `trackFocus`), and a reported "did-focus" activates that
// webview's editor group. The Overseer primary takes focus for Open Overseer View; when the Agent
// grid is opened right after, before the grid's new webview holds the DOM focus, the primary's
// late poll still sees focus and reports it, and VS Code activates the primary's group again
// although the grid stays the active tab of its own group. On a loaded machine that echo arrives
// after the grid is shown. For a short settle period after the request, focus that went back to
// the view that had it before (or never left it) is given to the requested view once. Anything the owner does
// (input in a view, another view request, the requested view closing) ends the hold, and focus
// moving to any other tab (an Agent tab the owner clicked, their own file) is never undone.

const SETTLE_MS = 1500;
const GRACE_MS = 400;
const MAX_REVEALS = 1;

/**
 * @param {object} o
 * @param {() => boolean} o.isActive      the requested view is the active editor
 * @param {() => boolean} o.stolenBack    the active editor is the view focused before (the late echo's source)
 * @param {() => void} o.reveal           reveal the requested view with focus
 * @param {() => boolean} o.cancelled     the owner moved on (input, a newer view request, view gone)
 * @param {(check: () => void) => {dispose(): void}} o.subscribe  editor focus/tab changes
 */
function holdFocus({ isActive, stolenBack, reveal, cancelled, subscribe, settleMs = SETTLE_MS, graceMs = GRACE_MS,
  maxReveals = MAX_REVEALS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  // Events from before the requested view's own reveal landed (the previous view still active) are
  // not a steal. A steal is focus going back after the view was seen active, or, once the grace
  // period passed, the view never having become active while the previous one kept the focus.
  let reveals = 0, done = false, armed = isActive(), graceOver = false, subscription;
  const timers = [];
  const stop = () => {
    if (done) return;
    done = true;
    timers.forEach(timer => clearTimer(timer));
    subscription?.dispose();
  };
  const check = () => {
    if (done) return;
    if (cancelled()) { stop(); return; }
    if (isActive()) { armed = true; return; }
    if ((!armed && !graceOver) || !stolenBack()) return;
    if (reveals >= maxReveals) { stop(); return; }
    reveals++;
    reveal();
  };
  subscription = subscribe(check);
  for (const [ms, fn] of [[graceMs, () => { graceOver = true; check(); }], [settleMs, stop]]) {
    const timer = setTimer(fn, ms);
    timer?.unref?.();
    timers.push(timer);
  }
  return { stop, get reveals() { return reveals; }, get done() { return done; } };
}

module.exports = { holdFocus, SETTLE_MS, GRACE_MS, MAX_REVEALS };
