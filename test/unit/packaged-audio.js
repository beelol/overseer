// AC-327: the only audio Overseer ships is the Overseer pack's twelve tones (daemon/assets/reactor,
// compiled into the daemon). No other audio file may be checked in or packaged: not in the VSIX,
// not in a standalone app bundle, not in the phone app. A built VSIX (extension/overseer-*.vsix) and
// a standalone build (OVERSEER_STANDALONE_TEST_BUILD, or OVERSEER_PACKAGED_AUDIO_APP for any .app)
// are checked when present; each one checked is printed with its audio files.
const assert = require('assert'), fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '../..');
const AUDIO = /\.(mp3|wav|m4a|aac|ogg|oga|opus|caf|aiff?|flac|wma|mid|midi)$/i;
const TONES = JSON.parse(fs.readFileSync(path.join(root, 'daemon/assets/reactor/manifest.json'), 'utf8'));
const toneFiles = (TONES.cues || TONES).map(c => `daemon/assets/reactor/${c.mp3}`).sort();

// The repository: exactly the twelve tones.
const tracked = cp.execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(p => AUDIO.test(p)).sort();
assert.deepStrictEqual(tracked, toneFiles, 'the only audio checked in is the Overseer pack\'s twelve tones');
console.log(`PASS the repository holds only the ${tracked.length} Overseer tones`);

// The VSIX: no audio at all (the tones live in the daemon binary).
const vsixes = fs.readdirSync(path.join(root, 'extension')).filter(f => /^overseer-.*\.vsix$/.test(f));
for (const f of vsixes) {
  const audio = cp.execFileSync('unzip', ['-Z1', path.join(root, 'extension', f)]).toString().split('\n').filter(p => AUDIO.test(p));
  console.log(`${f}: ${audio.length} audio files${audio.length ? ': ' + audio.join(', ') : ''}`);
  assert.deepStrictEqual(audio, [], `${f} packages no audio file`);
}
if (!vsixes.length) console.log('SKIP no built VSIX (run node extension/scripts/package.js first)');

// A standalone app bundle: no audio file of Overseer's own (the daemon carries the tones inside it).
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p, out); else if (AUDIO.test(e.name)) out.push(p);
  }
  return out;
}
const apps = [];
if (process.env.OVERSEER_STANDALONE_TEST_BUILD) for (const f of fs.readdirSync(process.env.OVERSEER_STANDALONE_TEST_BUILD)) if (f.endsWith('.app')) apps.push(path.join(process.env.OVERSEER_STANDALONE_TEST_BUILD, f));
if (process.env.OVERSEER_PACKAGED_AUDIO_APP) apps.push(process.env.OVERSEER_PACKAGED_AUDIO_APP);
for (const app of apps) {
  const audio = walk(app).map(p => path.relative(app, p));
  console.log(`${path.basename(app)}: ${audio.length} audio files${audio.length ? ': ' + audio.join(', ') : ''}`);
  assert.deepStrictEqual(audio, [], `${path.basename(app)} packages no audio file`);
}
if (!apps.length) console.log('SKIP no standalone app bundle given');
console.log('PASS nothing but the Overseer tones is packaged');
