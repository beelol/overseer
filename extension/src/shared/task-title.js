// A task's title from its first line, shared by the extension's New Agent and the phone's parity
// test (phone/src/screens/__tests__/vscode-words.test.ts). Nothing required: test/unit/shared-modules.js.
'use strict';

/** The first non-empty line, spaces squashed, cut at a word under 60 characters; '' for no line. */
function titleLine(prompt) {
  const line = String(prompt || '').split('\n').map(l => l.trim()).find(Boolean);
  if (!line) return '';
  const clean = line.replace(/\s+/g, ' ');
  if (clean.length <= 60) return clean;
  const cut = clean.slice(0, 60); const space = cut.lastIndexOf(' ');
  return (space > 30 ? cut.slice(0, space) : cut).replace(/[,.;:]$/, '') + '…';
}

module.exports = { titleLine };
