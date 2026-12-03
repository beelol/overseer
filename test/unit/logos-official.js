// Overseer ships one company logo, GitHub's, unchanged and in its own colours, and names every tool in
// plain text with a plain icon (extension/NOTICE.md).
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = path.join(__dirname, '../../extension/media');
const read = name => fs.readFileSync(path.join(media, name), 'utf8');

const dom = new JSDOM('<main></main>', { runScripts: 'outside-only' }), w = dom.window;
for (const name of ['logos.js', 'ui.js']) w.eval(read(name));

assert.deepEqual(Object.keys(w.OverseerLogos), ['github']);
assert.equal(w.OverseerLogos.github().getAttribute('class'), 'logo logo-github');
assert.match(read('base.css'), /\.logo-github path \{ fill: #fff; \}/);
assert.match(read('base.css'), /body\.vscode-light \.logo-github path, body\.vscode-high-contrast-light \.logo-github path \{ fill: #000; \}/);

for (const harness of ['claude', 'codex', 'codex-app', 'opencode', 'opencode-serve', 'antigravity']) assert.ok(w.OverseerUI.harnessMark(harness).classList.contains('codicon-hubot'), harness);
assert.ok(w.OverseerUI.harnessMark('generic').classList.contains('codicon-terminal'));

assert.ok(!fs.existsSync(path.join(media, 'logos')), 'no folder of company logos ships');
dom.window.close();
console.log('PASS only GitHub\'s logo ships, in its own colours; tools have plain icons and their names');
