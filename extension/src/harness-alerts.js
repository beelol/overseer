// A tool Overseer installs itself (daemon/harness-pins.json), as the owner reads it. Its Accounts
// row says "Installing…", or that it could not be installed, with Try again; the pickers show a
// tool that could not be installed disabled, with the same words. Never a toast, a progress
// notification or a dialog, and never the daemon's own error text: only its typed reason.
'use strict';
const Plain = require('../media/plain-words.js');

const INSTALLING = 'Installing…';
const FAILED = 'Could not be installed';
const TRY_AGAIN = 'Try again';
const NOT_INSTALLED = 'tool_not_installed';
const WHY = {
  not_found: 'its download is no longer there',
  network: 'its download could not be reached',
  checksum_mismatch: 'its download was not the file Overseer expects',
  wrong_version: 'its download was another version',
  downloads_off: 'this copy of Overseer does not download tools',
};

/** "Antigravity could not be installed: its download is no longer there." */
function sentence(name, reason) {
  const why = WHY[reason];
  return `${name} could not be installed${why ? ': ' + why : ''}.`;
}

/** An account row's words while its tool is not there, from the account's status. */
function row(status, name) {
  if (!status || status.installed !== false) return null;
  if (status.install?.state === 'failed') return { text: FAILED, tip: `${sentence(name, status.install.reason)} ${TRY_AGAIN} installs it.`, retry: true };
  if (status.installing) return { text: INSTALLING, tip: `Overseer is installing ${name}.` };
  return null;
}

/** Why a tool cannot be picked, from the tools list's entry; null when it can. */
function blocked(harness) {
  const pin = harness?.pin;
  if (!pin || harness.installed || pin.state !== 'failed') return null;
  const name = pin.name || Plain.harness(harness.harness);
  return { hint: FAILED.toLowerCase(), why: `${sentence(name, pin.reason)} ${TRY_AGAIN} from its row in Accounts.` };
}

/** A tools list entry as a webview gets it: the typed state, never the error's text or paths. */
function shown(harness) {
  const pin = harness.pin;
  if (!pin) return { pin: null, unavailable: null };
  return { pin: { tool: pin.tool, name: pin.name, version: pin.version, state: pin.state, reason: pin.reason || null }, unavailable: blocked(harness) };
}

/** The daemon's refusal to start on a tool that could not be installed, in plain words. */
function refusal(error) {
  if (!error || error.code !== NOT_INSTALLED) return null;
  const data = error.data || {};
  const name = data.name || Plain.harness(data.tool);
  return `${sentence(name, data.reason)} ${TRY_AGAIN} from its row in Accounts.`;
}

/** The row's Try again: one more attempt, asked of the daemon. */
function retry(client, harness) {
  return client.request('harness.install', { harness });
}

module.exports = { INSTALLING, FAILED, TRY_AGAIN, NOT_INSTALLED, WHY, sentence, row, blocked, shown, refusal, retry };
