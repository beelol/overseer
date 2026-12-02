// Windows of one profile share one settings.json. When two of them save it at the same moment
// (every window mirrors the daemon's Continuity settings on the same event), VS Code keeps the
// losing window's copy as unsaved ("File Modified Since"), and every later settings write an
// extension makes from that window fails with "the file has unsaved changes" until it restarts:
// a toggle then does nothing. Overseer's own user-settings writes therefore take turns through a
// lock in the profile's global storage, which the windows of one profile share.
const fs = require('fs');
const path = require('path');

let lockPath;
/** Long enough for the other windows to see a save before one of them writes again. */
const HOLD_MS = 200;
/** Never wait for the lock for good: a crashed window's lock is stale after this. */
const WAIT_MS = 5000, STALE_MS = 10000;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function init(context) {
  const dir = context?.globalStorageUri?.fsPath;
  lockPath = dir ? path.join(dir, 'settings-write.lock') : undefined;
}

async function acquire() {
  if (!lockPath) return false;
  try { fs.mkdirSync(path.dirname(lockPath), { recursive: true }); } catch { return false; }
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try { fs.mkdirSync(lockPath); return true; }
    catch (error) {
      if (error.code !== 'EEXIST') return false;
      try { if (Date.now() - fs.statSync(lockPath).mtimeMs > STALE_MS) { fs.rmdirSync(lockPath); continue; } } catch {}
      if (Date.now() > deadline) return false;
      await delay(20 + Math.random() * 30);
    }
  }
}

/** Run fn (which writes user settings) while no other window of this profile writes them. */
async function serial(fn) {
  const held = await acquire();
  try { return await fn(); }
  finally {
    if (held) {
      await delay(HOLD_MS);
      try { fs.rmdirSync(lockPath); } catch {}
    }
  }
}

module.exports = { init, serial };
