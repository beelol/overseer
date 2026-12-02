// Mods live only in their own repositories; Overseer's repository holds only their pins (AGENTS.md).
// Fails when mod content is in the repository: a catalog entry carrying more than a pin, a tracked
// mod.toml for a real mod, or a tracked file byte-identical to a file a pinned mod uses.
const assert = require('assert'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '../..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'daemon/src/mods/catalog.json'), 'utf8'));
const PIN = ['id', 'repo', 'ref', 'commit', 'fingerprint', 'files'].sort().join();
const FILE = ['path', 'bytes', 'sha256'].sort().join();
// Mods with their own repository that the catalog does not list (installed from GitHub by hand).
const OWN = ['no-watermarks'];
const problems = [];
for (const e of catalog) {
  if (Object.keys(e).sort().join() !== PIN) problems.push(`catalog ${e.id}: holds ${Object.keys(e).join(', ')}; only a pin (${PIN}) belongs here`);
  if (e.repo !== `github.com/beelol/overseer-mod-${e.id}`) problems.push(`catalog ${e.id}: points at ${e.repo}, not its own repository`);
  if (!/^[0-9a-f]{40}$/.test(e.commit) || !/^[0-9a-f]{64}$/.test(e.fingerprint)) problems.push(`catalog ${e.id}: commit or fingerprint is not exact`);
  for (const f of e.files) if (Object.keys(f).sort().join() !== FILE) problems.push(`catalog ${e.id}: file ${f.path} holds more than its size and hash`);
}
// Every file a pinned mod uses, by hash. Plain license texts are shared by unrelated projects.
const used = new Map();
for (const e of catalog) for (const f of e.files)
  if (!/(^|\/)(LICENSE|NOTICE|COPYING)[^/]*$/.test(f.path) && f.bytes > 64) used.set(f.sha256, `${e.id}:${f.path}`);
const ids = new Set([...catalog.map(e => e.id), ...OWN]);
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
for (const p of tracked) {
  const full = path.join(root, p);
  let stat; try { stat = fs.lstatSync(full); } catch { continue; }
  if (!stat.isFile()) continue;
  const bytes = fs.readFileSync(full);
  const hit = used.get(crypto.createHash('sha256').update(bytes).digest('hex'));
  if (hit) problems.push(`${p}: is ${hit}, a pinned mod's own file`);
  if (path.basename(p) === 'mod.toml' || (p.endsWith('.toml') && /^schema_version\s*=/m.test(bytes.toString()))) {
    const id = (bytes.toString().match(/^id\s*=\s*"([^"]*)"/m) || [])[1];
    if (ids.has(id)) problems.push(`${p}: a mod.toml for the real mod ${id}; tests build synthetic mods instead`);
  }
}
// The tests' catalog stand-ins are synthetic: each says so, and none is a pinned mod's own mod.toml.
const standins = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/mods/catalog-manifests.json'), 'utf8'));
for (const [id, text] of Object.entries(standins)) {
  if (!/^summary = "Test stand-in/m.test(text)) problems.push(`catalog-manifests.json ${id}: a stand-in's summary starts "Test stand-in"`);
  const hit = used.get(crypto.createHash('sha256').update(text).digest('hex'));
  if (hit) problems.push(`catalog-manifests.json ${id}: is ${hit}`);
}
assert.deepStrictEqual(problems, [], 'mod content in the repository:\n' + problems.join('\n'));
console.log('no-mod-content: 1 of 1 passed');
