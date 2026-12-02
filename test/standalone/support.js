const fs = require('fs');

/** Remove an isolated Unix-socket pathname only after its exact daemon is gone and it refuses. */
async function removeStoppedSocket({ socket, pid, pids, request }) {
  if (pids().includes(pid)) throw new Error(`Refusing to remove ${socket}: daemon pid ${pid} still runs.`);
  if (!fs.existsSync(socket)) return false;
  let refused = false;
  try { await request(socket, 'hello'); } catch { refused = true; }
  if (!refused) throw new Error(`Refusing to remove ${socket}: it still accepts connections.`);
  fs.unlinkSync(socket);
  return true;
}

module.exports = { removeStoppedSocket };
