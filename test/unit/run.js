// Runs every extension unit test in test/unit and reports how many passed (used by npm test and scripts/test-all).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && f !== 'run.js').sort();
const jobs = process.argv.includes('--parallel') ? 2 : 1;
const root = path.join(__dirname, '..', '..');

// Some tests load real packages from these lockfiles (jsdom from the phone, yazl and yauzl from the
// VSIX packaging tool). A fresh checkout has none, so install them first as scripts/test-all does:
// `npm ci --ignore-scripts`, nothing of a dependency runs.
for (const dir of ['phone', 'extension/tooling/vsce']) {
  if (fs.existsSync(path.join(root, dir, 'node_modules'))) continue;
  console.log(`install ${dir}/node_modules (npm ci, first time in this checkout)`);
  const r = cp.spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', dir], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`${dir} has no node_modules and npm ci could not install them: run \`npm ci --ignore-scripts --prefix ${dir}\`, then run the tests again`);
    process.exit(1);
  }
}
// The standalone editor tests check the registry-pinned YAML language VSIX, kept under /private/tmp
// (a reboot clears it): put it back at its pinned size and sha256 if it is missing.
try { require('../standalone/fetch-yaml-pin').ensure(); } catch (error) {
  console.error(`the pinned YAML language VSIX could not be fetched: ${error.message || error}`);
  process.exit(1);
}

async function main() {
  const results = new Array(files.length);
  let next = 0;
  const runFile = async index => {
    const file = files[index];
    const started = Date.now();
    results[index] = await new Promise(resolve => {
      cp.execFile(process.execPath, [path.join(__dirname, file)], { maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ ok: !error, output: stdout + stderr, elapsed: Date.now() - started });
      });
    });
  };
  // This real socket/CLI fixture has an existing eight-second watchdog. Finish
  // it before updater Git/process labs compete for the same OS resources. All
  // other files keep the two-worker pool; every file still runs exactly once.
  const isolated = jobs > 1 ? files.indexOf('deploy-preflight.js') : -1;
  if (isolated >= 0) await runFile(isolated);
  async function worker() {
    while (next < files.length) {
      const index = next++;
      if (index !== isolated) await runFile(index);
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker));
  let passed = 0;
  for (const [index, result] of results.entries()) {
    const { ok, output, elapsed } = result;
    if (ok) passed++;
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${files[index]} (${elapsed}ms)${ok ? '' : '\n' + output.split('\n').slice(-15).join('\n')}`);
  }
  console.log(`${passed} of ${files.length} passed`);
  process.exitCode = passed === files.length ? 0 : 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
