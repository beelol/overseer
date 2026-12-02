const vscode = require('vscode');
const { execFile } = require('child_process');
const path = require('path');

function localInstallFailure(error) {
  // Replace only upstream's product/version phrase, preserving ids and paths.
  const message = String(error?.message || error).replace(/(not compatible with )VSCodium(?= ['"]\d)/g, '$1Overseer');
  return new Error('The extension could not install in Overseer: ' + message);
}

async function installLocalVsix() {
  const files = await vscode.window.showOpenDialog({ title: 'Install a local extension', filters: { 'VS Code extension': ['vsix'] }, canSelectMany: false });
  if (!files?.length) return;
  const file = files[0];
  if (file.scheme !== 'file') throw new Error('Choose a local VSIX file.');
  const manifest = await new Promise((resolve, reject) => execFile('/usr/bin/unzip', ['-p', file.fsPath, 'extension/package.json'], { maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, raw) => {
    if (error) { reject(new Error('This file has no readable extension manifest.')); return; }
    try { resolve(JSON.parse(raw)); } catch { reject(new Error('The extension manifest is invalid.')); }
  }));
  const source = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  const detail = [`File: ${path.basename(file.fsPath)}`, `Extension: ${manifest.publisher || 'Unknown publisher'}.${manifest.name || 'Unknown extension'} ${manifest.version || ''}`,
    `Source: ${source || 'Not declared by its publisher'}`, `License: ${manifest.license || 'Not declared: review its bundled license before installing'}`,
    'Code OSS compatibility and redistribution rights are not guaranteed. This extension runs with editor access.'].join('\n');
  const answer = await vscode.window.showWarningMessage('Install this local extension?', { modal: true, detail }, 'Install Extension');
  if (answer !== 'Install Extension') return;
  try { await vscode.commands.executeCommand('workbench.extensions.installExtension', file); }
  catch (error) { throw localInstallFailure(error); }
}
module.exports = { installLocalVsix, localInstallFailure };
