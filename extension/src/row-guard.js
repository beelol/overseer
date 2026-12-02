// The Hierarchy's row buttons (Archive, Stop, Pin and the rest) after its rows moved or went away: a click does nothing until the pointer has moved. Archiving or stopping an
// agent moves the rows at once, so the second click of a double click, where that agent's row was,
// would otherwise act on the agent that moved there. Moving, then clicking, acts as ever.
//
// The extension host cannot see the pointer: the standalone app's main process watches it on the
// main window (standalone/native/coordinator.mjs, methods rowsMoved and rowsHeld). Without that
// process (no native bridge) nothing is held.
'use strict';

class RowGuard {
  /** request(method): the native window bridge (StandaloneWindows.request). */
  constructor(request) {
    this.request = request;
    this.mark = undefined;
  }
  /** The rows moved: their buttons wait for the pointer to move from where it is now. */
  rowsMoved() {
    this.mark = Promise.resolve().then(() => this.request('rowsMoved')).then(() => true, () => false);
  }
  /** Whether a row button's click acts: no rows moved since the pointer last did. */
  async allows() {
    const mark = this.mark;
    if (!mark) return true;
    if (!(await mark)) { if (this.mark === mark) this.mark = undefined; return true; }
    const held = await Promise.resolve().then(() => this.request('rowsHeld')).then(Boolean, () => false);
    if (!held && this.mark === mark) this.mark = undefined;
    return !held;
  }
}

module.exports = { RowGuard };
