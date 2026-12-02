'use strict';
// The one UI host scripts/test-all uses: a hidden, isolated development build of the standalone app
// (VS Code is retired, AGENTS.md "Standalone only"). It is built once per run from the run's VSIX and
// the pinned VSCodium archive, and every packaged-UI scenario runs in it. Nothing here launches VS Code.
// It is a test host (--test-host): "Overseer Test", with no Dock icon and not in ⌘-Tab, so the owner never sees it.
const fs = require('fs'), os = require('os'), path = require('path');

const STAGE = 'Build the isolated standalone app (UI host)';

/** The command that builds the host, or why it cannot be built (no pinned archive on this Mac). */
function plan({ root, vsix, env = process.env }) {
  const found = require('./vscodium-archive').find({ home: env.HOME || os.homedir(), env });
  if (!found.archive) return { error: `no pinned VSCodium archive (looked at ${found.searched.join(', ')}; set OVERSEER_VSCODIUM_ARCHIVE). UI scenarios run only in the standalone app; they were not run in VS Code.` };
  // Canonical (no /var → /private/var link): the harness refuses an app path that is not its realpath.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-ui-host-')));
  const build = path.join(dir, 'standalone-gate'); // scripts/standalone requires a standalone-* root
  return { dir, build, archive: found.archive, command: [process.execPath, [path.join(root, 'scripts/standalone'), 'build', '--root', build, '--archive', found.archive, '--vsix', vsix, '--connection', 'isolated', '--distribution', 'development', '--test-host']] };
}

/** What each scenario process gets: the private runtime of the hidden isolated app (never the owner's HOME). */
function scenarioEnv(build) {
  // HOME is /var/empty, so Playwright (audit, narrow-chat, agent-grid) is pointed at the Chromium the
  // run's "Prepare pinned Chromium" stage installed under the real cache (read-only browser binaries).
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), 'Library/Caches/ms-playwright');
  return { HOME: '/var/empty', OVERSEER_TEST_PRIVATE_RUNTIME: '1', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_STANDALONE_TEST_BUILD: build, PLAYWRIGHT_BROWSERS_PATH: browsers };
}

module.exports = { STAGE, plan, scenarioEnv };
