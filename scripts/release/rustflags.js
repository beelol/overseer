// Release builds map the builder's home, Cargo and target folders to neutral names, so the binaries'
// panic locations, debug paths and the C/C++ `__FILE__` strings of bundled native code (whisper.cpp
// in the listener, SQLite and ring in the daemon) carry no personal paths (AC-330). Returns the
// environment additions for a cargo build.
const os = require('os');
const path = require('path');

const repo = path.resolve(__dirname, '..', '..');

/** [from, to] pairs, least specific first. */
function prefixMaps(env = process.env) {
  const home = os.homedir();
  const cargo = env.CARGO_HOME ? path.resolve(env.CARGO_HOME) : path.join(home, '.cargo');
  // cargo builds into CARGO_TARGET_DIR when it is set (test runs and dev daemons set it); build
  // scripts copy C sources there (whisper-rs-sys), so their `__FILE__` paths start with it.
  const target = env.CARGO_TARGET_DIR ? path.resolve(repo, env.CARGO_TARGET_DIR) : path.join(repo, 'target');
  return [[home, '/home'], [cargo, '/cargo'], [target, '/target']];
}

function releaseRustEnv(env = process.env) {
  const maps = prefixMaps(env);
  // rustc applies the last matching remap, so the more specific folders come last.
  const remaps = maps.map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  const existing = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
    : (env.RUSTFLAGS || '').split(/\s+/);
  const flags = [...existing.filter(Boolean), ...remaps];
  // The cc and cmake crates read CFLAGS and CXXFLAGS split on whitespace, so a folder with a space
  // cannot be passed there; clang picks the longest matching prefix, whatever the order.
  const cmaps = maps.filter(([from]) => !/\s/.test(from)).map(([from, to]) => `-ffile-prefix-map=${from}=${to}`);
  const cflags = name => [env[name], ...cmaps].filter(Boolean).join(' ');
  return { CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'), CFLAGS: cflags('CFLAGS'), CXXFLAGS: cflags('CXXFLAGS') };
}

module.exports = { releaseRustEnv, prefixMaps };
