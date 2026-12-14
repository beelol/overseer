// LaunchServices runs in the trusted desktop session, never in an agent's sandbox.
'use strict';
const fs = require('fs/promises');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);

function text(value) {
  return typeof value === 'string' && value.trim() && value.length <= 4096 && !/\p{Cc}/u.test(value);
}

function validate(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).some(key => !['application', 'path', 'open_mode'].includes(key))) {
    throw new Error('Unsupported desktop open request.');
  }
  const app = request.application;
  if (!app || typeof app !== 'object' || Object.keys(app).some(key => !['kind', 'value'].includes(key)) || !text(app.value)) {
    throw new Error('Choose an application name, bundle ID or absolute .app path.');
  }
  if (app.kind === 'name') {
    if (app.value.startsWith('-') || app.value.includes('/')) throw new Error('Invalid application name.');
  } else if (app.kind === 'bundle_id') {
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(app.value)) throw new Error('Invalid application bundle ID.');
  } else if (app.kind === 'path') {
    if (!path.isAbsolute(app.value) || !app.value.endsWith('.app')) throw new Error('Choose an absolute .app path.');
  } else throw new Error('Unsupported application selector.');
  if (request.path != null && (!text(request.path) || !path.isAbsolute(request.path))) {
    throw new Error('The document or project must be an absolute local path.');
  }
  const mode = request.open_mode || 'document';
  if (!['document', 'unity_project'].includes(mode)) throw new Error('Unsupported desktop opening mode.');
  if (mode === 'unity_project' && (app.kind !== 'path' || !request.path)) {
    throw new Error('Unity project opening needs the exact editor .app and project paths.');
  }
  return { app, mode };
}

async function localPath(file, directory) {
  const resolved = await fs.realpath(file);
  const stat = await fs.stat(resolved);
  if (directory ? !stat.isDirectory() : !stat.isDirectory() && !stat.isFile()) {
    throw new Error(`Not a ${directory ? 'directory' : 'local document or directory'}: ${file}`);
  }
  return resolved;
}

/** Only normal document opening and a fixed Unity project argument are allowed. */
async function openDesktop(request, { trusted, platform = process.platform, run = execFile, expiresMs = Infinity } = {}) {
  if (!trusted) throw new Error('Desktop opening requires a trusted workspace.');
  if (platform !== 'darwin') throw new Error('Desktop opening is supported only on macOS.');
  const { app, mode } = validate(request);
  const selected = app.kind === 'path' ? await localPath(app.value, true) : app.value;
  if (app.kind === 'path' && !selected.endsWith('.app')) throw new Error('The selected path must resolve to an .app bundle.');
  const target = request.path ? await localPath(request.path, mode === 'unity_project') : null;
  const args = [app.kind === 'bundle_id' ? '-b' : '-a', selected];
  if (mode === 'unity_project') {
    const plist = path.join(selected, 'Contents', 'Info.plist');
    const bundle = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], { encoding: 'utf8', timeout: 5000, maxBuffer: 8192 });
    if (bundle.stdout.trim() !== 'com.unity3d.UnityEditor5.x') throw new Error('Unity project mode requires a Unity editor application bundle.');
    await localPath(path.join(target, 'Assets'), true);
    await localPath(path.join(target, 'ProjectSettings'), true);
    // A new instance receives the fixed project argument even if another editor is running.
    args.unshift('-n');
    args.push('--args', '-projectPath', target);
  } else if (target) args.push('--', target);
  if (Date.now() >= expiresMs) throw new Error('Desktop launch request expired before opening; no launch was attempted.');
  try {
    await run('/usr/bin/open', args, { encoding: 'utf8', timeout: 20000, maxBuffer: 8192 });
  } catch (error) {
    if (error.killed || error.code === 'ETIMEDOUT') throw new Error('LaunchServices did not return in time; launch outcome unknown. Check the desktop before retrying.');
    const detail = String(error.stderr || error.message || error).trim();
    throw new Error(`LaunchServices could not open ${selected}: ${detail}`);
  }
  return `LaunchServices accepted opening ${selected}${target ? ` with ${target}` : ''}. Application readiness, project loading and licensing have not been verified`;
}

module.exports = { openDesktop };
