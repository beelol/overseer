#!/usr/bin/env node
// Provides the registry-pinned YAML language VSIX that the standalone editor tests install.
// It lives under /private/tmp on purpose (editor-support refuses anything else), so a reboot
// clears it; this puts it back from the pinned Open VSX URL and accepts it only at the exact
// size and sha256 in yaml-language-pin.json. Nothing is installed or executed here.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const pin = require('./yaml-language-pin.json');

const DIR = '/private/tmp/overseer-native-editor03-openvsx-2.0.0';
const FILE = path.join(DIR, `${pin.id}-${pin.version}.vsix`);

function matches(file) {
  try {
    const data = fs.readFileSync(file);
    return data.length === pin.bytes && crypto.createHash('sha256').update(data).digest('hex') === pin.sha256;
  } catch { return false; }
}

function ensure() {
  if (matches(FILE)) return { file: FILE, fetched: false };
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const partial = FILE + '.partial-' + process.pid;
  try {
    cp.execFileSync('curl', ['-fsSL', '--proto', '=https', '--max-time', '120', '-o', partial, pin.source], { stdio: ['ignore', 'ignore', 'pipe'] });
    if (!matches(partial)) throw Error(`downloaded ${pin.id} ${pin.version} does not match the pinned size and sha256`);
    fs.renameSync(partial, FILE);
  } finally { fs.rmSync(partial, { force: true }); }
  return { file: FILE, fetched: true };
}

module.exports = { ensure, FILE };
if (require.main === module) {
  try { const r = ensure(); console.log(`${r.fetched ? 'fetched' : 'present'}: ${r.file} (sha256 ${pin.sha256.slice(0, 12)}…)`); }
  catch (error) { console.error(String(error.message || error)); process.exit(1); }
}
