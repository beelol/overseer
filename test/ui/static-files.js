#!/usr/bin/env node
// Serves the files under a folder over loopback HTTP, for scenario daemons' stand-in release
// downloads (test/ui/mod-catalog.js). Usage: static-files.js ROOT PORT_FILE. Exits with its parent.
const http = require('http'), fs = require('fs'), path = require('path');
const [root, portFile] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
});
server.listen(0, '127.0.0.1', () => {
  // mod-catalog.js treats the existence of this file as readiness.
  const pending = portFile + '.tmp';
  fs.writeFileSync(pending, String(server.address().port));
  fs.renameSync(pending, portFile);
});
setInterval(() => { try { process.kill(process.ppid, 0); } catch { process.exit(0); } }, 1000);
