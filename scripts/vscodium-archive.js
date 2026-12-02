'use strict';
// The pinned VSCodium archive (standalone/base.json) that the standalone app is built from. It is
// never downloaded here: an explicit path wins, then the folders that already hold it on this Mac.
// Used by scripts/deploy (to rebuild ~/Applications/Overseer.app) and scripts/test-all (to build the
// isolated standalone app the UI scenarios run in).
const fs = require('fs'), os = require('os'), path = require('path');

/** Where to look, in order. `name` is the archive's file name from the pin. */
function candidates({ explicit, home = os.homedir(), deployCache, name, env = process.env }) {
  if (explicit) return [path.resolve(explicit)];
  const list = [];
  if (env.OVERSEER_VSCODIUM_ARCHIVE) list.push(path.resolve(env.OVERSEER_VSCODIUM_ARCHIVE));
  if (deployCache) list.push(path.join(deployCache, 'vscodium', name));
  list.push(path.join(home, 'Library/Caches/overseer-deploy/vscodium', name));
  list.push(path.join(home, '.cache/overseer-closeout/inputs', name));
  return [...new Set(list)];
}

/** { archive: the first that exists or null, searched: every path looked at }. */
function find(options) {
  const pin = options.pin || JSON.parse(fs.readFileSync(path.join(__dirname, '../standalone/base.json'), 'utf8'));
  const searched = candidates({ ...options, name: path.basename(pin.url) });
  const archive = searched.find(file => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || null;
  return { archive, searched, sha256: pin.sha256 };
}

module.exports = { candidates, find };
