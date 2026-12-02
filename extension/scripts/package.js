// Development-only packager: builds the review bundle and the release daemon, copies the
// daemon binary for this platform into bin/, and packages the VSIX with pinned vsce.
//
//   node extension/scripts/package.js               a release build: OVERSEER_TEST_* hooks are ignored
//   node extension/scripts/package.js --test-hooks  a test build (the UI and standalone scenarios):
//       the daemon keeps its OVERSEER_TEST_* hooks (cargo feature test-hooks) and bin/test-hooks
//       tells the extension's own hooks (src/test-hooks.js) that they may be read
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

require('../../scripts/git-fallback').ensureGit('packager'); // AC-159
const root = path.resolve(__dirname, '..');
const repo = path.resolve(root, '..');
const provenance = require('./package-provenance');
const source = provenance.capture(repo);
const run = (cmd, args, cwd, env = process.env) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: false, env });
  if (r.error || r.status !== 0) { console.error(`${cmd} ${args.join(' ')} failed`); process.exit(r.status || 1); }
};
const args = process.argv.slice(2);
for (const arg of args) if (arg !== '--test-hooks') { console.error(`unknown option ${arg}; the only one is --test-hooks`); process.exit(2); }
const testHooks = args.includes('--test-hooks');
const toolRoot = path.join(root, 'tooling', 'vsce');
const tool = path.join(toolRoot, 'node_modules', '@vscode', 'vsce');
const installed = JSON.parse(fs.readFileSync(path.join(tool, 'package.json'), 'utf8'));
const required = JSON.parse(fs.readFileSync(path.join(toolRoot, 'package.json'), 'utf8')).devDependencies['@vscode/vsce'];
if (installed.version !== required) { console.error(`Expected vsce ${required}; run npm ci --prefix extension/tooling/vsce --ignore-scripts.`); process.exit(1); }
run(process.execPath, [path.join(root, 'branch-diff/scripts/build-review.js')], root);
run(process.execPath, [path.join(root, 'notifier/build.js')], root);
run(process.execPath, [path.join(root, 'listener/build.js')], root); // Voice Mode's listener (Gate R)
run(process.execPath, [path.join(root, 'menubar/build.js')], root); // Overseer in the menu bar (AC-262)
// The daemon says which commit it was built from (hello's `build`, `overseerd version`): deploys record it (AC-214).
const buildCommit = provenance.assertUnchanged(repo, source);
// No personal paths in the binary (AC-330): the home and Cargo folders are remapped.
const { releaseRustEnv } = require('../../scripts/release/rustflags');
run('cargo', ['build', '--release', '-p', 'overseerd', ...(testHooks ? ['--features', 'test-hooks'] : [])], repo, { ...process.env, ...releaseRustEnv(), OVERSEER_BUILD_COMMIT: buildCommit });
fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
const target = path.join(root, 'bin', `overseerd-${process.platform}-${process.arch}`);
// cargo builds into CARGO_TARGET_DIR when it is set (the test runs and dev daemons set it).
const cargoTarget = process.env.CARGO_TARGET_DIR ? path.resolve(repo, process.env.CARGO_TARGET_DIR) : path.join(repo, 'target');
fs.copyFileSync(path.join(cargoTarget, 'release/overseerd'), target);
fs.chmodSync(target, 0o755);
// The marker is what lets the extension read its own OVERSEER_TEST_* hooks; a release VSIX has none.
const marker = path.join(root, 'bin', 'test-hooks');
if (testHooks) fs.writeFileSync(marker, 'This VSIX is a test build: OVERSEER_TEST_* hooks are read.\n'); else fs.rmSync(marker, { force: true });
const out = path.join(root, `overseer-${JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version}.vsix`);
provenance.assertUnchanged(repo, source);
run(process.execPath, [path.resolve(tool, installed.bin.vsce), 'package', '--no-dependencies', '--allow-missing-repository', '-o', out], root);
provenance.assertUnchanged(repo, source);
console.log(out);
