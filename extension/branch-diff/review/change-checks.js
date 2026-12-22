// Pure checks on the text already in the diff worker. Never execute the file.
'use strict';

function inspectChanges(path, text, ranges) {
  const issues = [];
  if (/\.json$/i.test(path)) {
    try { JSON.parse(text); }
    catch { issues.push({ message: 'Invalid JSON' }); }
  }
  const markdown = /\.(?:md|markdown)$/i.test(path);
  const lines = text.split(/\r\n|\r|\n/);
  for (const [, , start, end] of ranges) {
    for (let line = start; line < end; line++) {
      const value = lines[line - 1] || '';
      if (/^(?:<{7,}|>{7,}|\|{7,})(?:\s|$)/.test(value)) issues.push({ line, message: 'Conflict marker' });
      if (!markdown && /[ \t]$/.test(value)) issues.push({ line, message: 'Trailing whitespace' });
      if (issues.length >= 20) return issues;
    }
  }
  return issues;
}
module.exports = { inspectChanges };
