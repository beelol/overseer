'use strict';
// BSD/Linux flock locks belong to the open file description inherited by the
// helper. Keep our descriptor open after the helper exits; crash closes it too.
const fs = require('fs');
const cp = require('child_process');
function acquire(file) {
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error('deployment lock must be a regular file');
    const darwin = process.platform === 'darwin';
    const result = cp.spawnSync(darwin ? '/usr/bin/lockf' : '/usr/bin/flock', darwin ? ['-k', '-t', '0', '3'] : ['-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === (darwin ? 75 : 1)) { fs.closeSync(fd); return null; }
    if (result.status !== 0) throw Error('could not acquire deployment lock: ' + result.stderr.trim());
    let closed = false;
    const release = () => { if (!closed) { closed = true; fs.closeSync(fd); } };
    release.fd = fd;
    return release;
  } catch (error) { fs.closeSync(fd); throw error; }
}
module.exports = { acquire };
