// The review's change letters, shared by the extension's review and the phone's parity tests.
// No `vscode`, no DOM, no Node built-ins: plain data and functions (test/unit/shared-modules.js).
'use strict';

// vscode.git Status values used by the vendored comparison code.
const STATUS = { A: 1, D: 6, R: 3, M: 5, T: 5, C: 1, U: 5 };
function statusLetter(s) {
  if (s === 1 || s === 9) return 'A';
  if (s === 2 || s === 6) return 'D';
  if (s === 7) return 'U';
  if (s === 3) return 'R';
  return 'M';
}

module.exports = { STATUS, statusLetter };
