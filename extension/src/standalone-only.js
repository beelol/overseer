// Overseer is the standalone app only (AGENTS.md "Standalone only"). Show Daemon Log:
// the standalone app has no Output panel (standalone-chrome.js PANELS hides it), so it opens the
// log channel's file in a window of its own.
// No `require('vscode')` here, so the unit tests can load it.
'use strict';
const fs = require('fs'), path = require('path');

/**
 * The file VS Code writes a log output channel to: `<context.logUri>/<channel name>.log` (the
 * extension host's log folder for this extension). When that name is absent (an editor version that
 * names it differently), the newest .log file in that folder or one level below it.
 */
function channelLogFile(logDir, name = 'Overseer') {
  if (!logDir) return null;
  const named = path.join(logDir, `${name}.log`);
  try { if (fs.statSync(named).isFile()) return named; } catch {}
  const found = [];
  const scan = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isFile() && e.name.endsWith('.log')) { try { found.push({ file, mtime: fs.statSync(file).mtimeMs }); } catch {} }
      else if (e.isDirectory() && depth > 0) scan(file, depth - 1);
    }
  };
  scan(logDir, 1);
  found.sort((a, b) => b.mtime - a.mtime);
  return found[0]?.file || null;
}

module.exports = { channelLogFile };
