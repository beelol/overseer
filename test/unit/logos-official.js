// Company logos keep their companies' own colours in every theme, and the built files match their sources.
const assert = require('assert'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '../..'), logos = path.join(root, 'extension/media/logos');
const built = () => Object.fromEntries([...fs.readdirSync(logos).map(f => path.join(logos, f)), path.join(root, 'extension/media/logos.js')].map(f => [f, fs.readFileSync(f, 'utf8')]));

const COLORS = {
  claude: { dark: ['#D97757'], light: ['#D97757'] },
  claudecode: { dark: ['#D97757'], light: ['#D97757'] },
  codex: { dark: ['#FFFFFF'], light: ['#000000'] },
  openai: { dark: ['#FFFFFF'], light: ['#000000'] },
  github: { dark: ['#FFFFFF'], light: ['#000000'] },
  opencode: { dark: ['#EEEEEE', '#EEEEEE'], light: ['#1F1F1F', '#1F1F1F'] },
};
for (const [name, themes] of Object.entries(COLORS)) for (const [theme, colors] of Object.entries(themes)) {
  const svg = fs.readFileSync(path.join(logos, `${name}-${theme}.svg`), 'utf8');
  assert.deepEqual([...svg.matchAll(/ fill="([^"]+)"/g)].map(m => m[1]), colors, `${name}-${theme}`);
}
assert.equal(fs.readdirSync(logos).length, 12, 'no other logo ships');

const css = ['base.css', 'chat.css', 'dashboard.css', 'run-panel.css'].map(f => fs.readFileSync(path.join(root, 'extension/media', f), 'utf8')).join('\n');
assert.doesNotMatch(css, /\.logo[^{}]*\{[^}]*[^-]color\s*:/, 'no view recolours a logo');

const before = built();
execFileSync(process.execPath, [path.join(root, 'extension/design/build-logos.js')]);
assert.deepEqual(built(), before, 'run extension/design/build-logos.js');
console.log('PASS company logos keep their own colours, and the built files match their sources');
