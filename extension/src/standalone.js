// Standalone keeps its editor profile separate. Development builds also isolate the daemon and
// harness homes; an explicitly packaged shared build uses the normal authoritative daemon.
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');

const APP_NAME = 'Overseer Dev';
const INSTANCE = 'dev-standalone-shell12';
const COMPONENT = 'standalone-shell12';

const windowOwners = new WeakMap();
function standaloneWindowOwner(context) {
  // A view's own scoped context (the Agent grid's tiles keep their state under a prefix) still has
  // its window's one identity: never one of its own, which blocked the main window.
  context = context?.overseerRootContext || context;
  if (windowOwners.has(context)) return windowOwners.get(context);
  let identity = context.storageUri?.toString();
  if (!identity) {
    // Empty workspaces need a persistent per-window identity too, never a shared fallback.
    identity = context.workspaceState.get('overseer.standalone.windowOwner');
    if (!identity) {
      identity = crypto.randomBytes(24).toString('hex');
      context.workspaceState.update('overseer.standalone.windowOwner', identity);
    }
  }
  const owner = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24);
  windowOwners.set(context, owner); return owner;
}
function standalonePresentationOwner(context) {
  return process.env.OVERSEER_NATIVE_BRIDGE ? standaloneWindowOwner(context) : '';
}

function isStandaloneApp(appName) {
  return appName === APP_NAME || appName === 'Overseer';
}

// Connection policy is part of the packaged artifact, never inferred from the user's logins or
// environment. The isolated shell remains the default; a daily-use build explicitly opts into
// the ordinary authoritative production daemon, using DaemonClient's production safeguards.
function standaloneConnection(extensionPath) {
  const native = process.env.OVERSEER_NATIVE_ROOT && path.join(process.env.OVERSEER_NATIVE_ROOT, 'connection.json');
  const file = native && fs.existsSync(native) ? native : path.join(extensionPath, 'standalone.json');
  if (!fs.existsSync(file)) return { mode: 'isolated' };
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!['isolated', 'shared'].includes(config.mode)) throw new Error('Unknown standalone connection policy.');
  return { mode: config.mode };
}

// `just dev` (scripts/dev-app) opens Overseer Dev paired to one dev daemon by these variables. Only
// the live source honours them (the extension in Development mode, as --extensionDevelopmentPath
// loads it); a packaged extension, the installed Overseer's included, never does.
const DEV_APP_PIN = { socket: 'OVERSEER_DEV_APP_SOCKET', instance: 'OVERSEER_DEV_APP_INSTANCE', daemon: 'OVERSEER_DEV_APP_DAEMON' };
function standaloneDevPin({ standalone, development, env = process.env }) {
  if (!standalone || !development) return null;
  const socket = env[DEV_APP_PIN.socket], instance = env[DEV_APP_PIN.instance];
  if (!socket || !path.isAbsolute(socket) || !/^dev-[a-z0-9][a-z0-9-]{0,31}$/.test(instance || '')) return null;
  return { socket, instance, daemon: env[DEV_APP_PIN.daemon] || null };
}

/** What every dev pair is called, everywhere the owner sees it (README "How Overseer runs"): "Overseer Dev ! NAME". */
const devAppLabel = instance => `Overseer Dev ! ${String(instance).replace(/^dev-/, '')}`;
/** The window title of a dev pair's app: the editor and folder, then its label. */
const devAppWindowTitle = instance => '${dirty}${activeEditorShort}${separator}${rootName}${separator}' + devAppLabel(instance);

function standalonePaths(globalStoragePath) {
  const root = path.resolve(globalStoragePath, COMPONENT);
  // macOS Unix-domain socket paths are limited to roughly 104 bytes; globalStorage is longer than
  // that in a named app/profile. A private, hashed /tmp directory remains instance-specific.
  const key = crypto.createHash('sha256').update(path.resolve(globalStoragePath)).digest('hex').slice(0, 12);
  const socketDir = path.join(os.tmpdir(), `${COMPONENT}-${process.getuid?.() ?? 'user'}-${key}`);
  return {
    root,
    home: path.join(root, 'home'),
    socketDir,
    socket: path.join(socketDir, 'overseerd.sock'),
    systemHome: path.join(root, 'empty-system-home'),
    disabledHarness: path.join(root, 'without-owner-logins'),
  };
}

function standaloneEnv(globalStoragePath, env = process.env) {
  const paths = standalonePaths(globalStoragePath);
  for (const dir of [paths.root, paths.home, paths.systemHome]) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(paths.socketDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.socketDir, 0o700);
  const out = { ...env,
    OVERSEER_INSTANCE: INSTANCE,
    OVERSEER_HOME: paths.home,
    OVERSEER_SOCKET: paths.socket,
    OVERSEER_SYSTEM_HOME: paths.systemHome,
    OVERSEER_CLAUDE_PATH: paths.disabledHarness,
    OVERSEER_CODEX_PATH: paths.disabledHarness,
    OVERSEER_OPENCODE_PATH: paths.disabledHarness,
    OVERSEER_GATEWAY_MDNS: 'off',
    OVERSEER_CONTINUITY_PROBES: 'off',
    OVERSEER_OLLAMA_URL: 'http://127.0.0.1:9',
  };
  // A harness may otherwise inherit an account even though its binary is disabled. Keep the first
  // shell incapable of seeing those account directories; adding accounts is a later criterion.
  delete out.CODEX_HOME;
  delete out.CLAUDE_CONFIG_DIR;
  delete out.OPENCODE_CONFIG_DIR;
  delete out.OVERSEER_HARNESS_ENV_PASSTHROUGH;
  return out;
}

module.exports = { APP_NAME, INSTANCE, COMPONENT, isStandaloneApp, standalonePaths, standaloneEnv, standaloneConnection, standaloneDevPin, DEV_APP_PIN, devAppLabel, devAppWindowTitle, standaloneWindowOwner, standalonePresentationOwner };
