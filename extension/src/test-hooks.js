// Test-only environment hooks (OVERSEER_TEST_*) on the extension side, the counterpart of the
// daemon's daemon/src/test_hooks.rs. A release VSIX ignores them: they are read only when the VSIX
// was packaged as a test build (`node extension/scripts/package.js --test-hooks` writes
// bin/test-hooks), which is what the UI and standalone scenarios install.
'use strict';
const fs = require('fs');
const path = require('path');

const MARKER = path.join(__dirname, '..', 'bin', 'test-hooks');
let cached;

/** Whether this extension honours OVERSEER_TEST_* hooks (cached: the marker never changes while running). */
function enabled(marker = MARKER) {
  if (marker !== MARKER) return fs.existsSync(marker);
  if (cached === undefined) cached = fs.existsSync(MARKER);
  return cached;
}

/** The value of a test hook, or undefined in a release build. */
function testHook(name, env = process.env, marker = MARKER) {
  if (!/^OVERSEER_TEST_[A-Z0-9_]+$/.test(name)) throw new Error(`${name} is not a test hook`);
  return enabled(marker) ? env[name] : undefined;
}

module.exports = { enabled, testHook, MARKER };
