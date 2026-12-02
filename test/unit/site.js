// The website (site/): its token sheet, brand copies and licence texts are current with their sources,
// no page, stylesheet or script names a colour of its own, every relative link and image resolves,
// nothing is fetched from another host, every page carries the Content-Security-Policy and has nothing
// written into it that the policy would refuse, no picture carries metadata, and each part of the home
// page has the line the mark says.
// The tree to publish (node site/build.js --out, copied into the public repository's clone by
// scripts/site-publish) is the site as it is served plus that repository's licence files and README,
// and nothing else. The rules that keep the published site safe are also shown to fail: each fault is
// planted alone in a throwaway copy, and both the check and --out must refuse it.
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '../..');
const build = (dir, ...args) => cp.spawnSync(process.execPath, [path.join(dir, 'site/build.js'), ...args], { encoding: 'utf8' });
const files = dir => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter(entry => entry.isFile())
  .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name))).sort();
const same = (a, b) => fs.readFileSync(a).equals(fs.readFileSync(b));

const r = build(root, '--check');
process.stdout.write(r.stdout); process.stderr.write(r.stderr);
if (r.status !== 0) { console.log('FAIL site'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-site-'));
try {
  // The tree to publish: every served file as it is in site/, without the build script, and the
  // public repository's own seven files.
  const out = path.join(tmp, 'out');
  const made = build(root, '--out', out);
  assert.equal(made.status, 0, made.stderr);
  const site = files(path.join(root, 'site')).filter(file => file !== 'build.js' && !path.basename(file).startsWith('.'));
  const own = ['.nojekyll', 'LICENSE-APACHE', 'LICENSE-MIT', 'LICENSES/Apache-2.0.txt', 'LICENSES/MIT.txt', 'README.md', 'REUSE.toml'];
  assert.deepEqual(files(out), [...site, ...own].sort(), 'the published tree is the site and the public repository\'s own files');
  for (const file of site) assert(same(path.join(out, file), path.join(root, 'site', file)), `${file} is published as it is in site/`);
  for (const file of own.filter(file => file.startsWith('LICENSE'))) assert(same(path.join(out, file), path.join(root, file)), `${file} is this repository's`);
  const holder = fs.readFileSync(path.join(root, 'REUSE.toml'), 'utf8').match(/^SPDX-PackageSupplier = "([^"]+)"$/m)[1];
  const reuse = fs.readFileSync(path.join(out, 'REUSE.toml'), 'utf8');
  assert(reuse.includes('path = "**"') && reuse.includes(`SPDX-FileCopyrightText = "${holder}"`) && reuse.includes('SPDX-License-Identifier = "MIT OR Apache-2.0"'), 'REUSE.toml gives every published file the licence and the holder');
  const readme = fs.readFileSync(path.join(out, 'README.md'), 'utf8');
  assert(/generated/.test(readme) && readme.includes('`site/`'), 'the README says the repository is generated from site/');
  assert(fs.readFileSync(path.join(root, 'scripts/site-publish'), 'utf8').includes(`MARK='${readme.split('\n')[0]}'`), 'scripts/site-publish knows the published README by its first line');
  assert.equal(build(root, '--out', out).status, 2, 'a folder that already holds files is refused');

  // Planted faults. The copy holds the site and the sources its build reads.
  const copy = path.join(tmp, 'copy');
  for (const part of ['site', 'extension/design/tokens.js', 'docs/design/brand/exports', 'LICENSE-MIT', 'LICENSE-APACHE', 'LICENSES', 'REUSE.toml']) {
    fs.cpSync(path.join(root, part), path.join(copy, part), { recursive: true });
  }
  // The copy's own build, read as a module: its checks answer with the rule that is broken and where.
  const checks = require(path.join(copy, 'site/build.js'));
  assert.deepEqual(checks.problems(), [], 'the copy passes before a fault is planted');
  let planted = 0;
  const fault = (what, file, change, rule) => {
    const target = path.join(copy, 'site', file), before = fs.existsSync(target) ? fs.readFileSync(target) : null;
    const after = change(before);
    fs.writeFileSync(target, after);
    // A fault written into a page is reported at its line; every other fault at its file.
    const line = rule === 'inline' ? `:${after.toString('utf8').split('\n').findIndex(text => text.includes('written in')) + 1}` : '';
    const refused = path.join(tmp, `refused-${planted++}`), publish = build(copy, '--out', refused);
    assert.deepEqual(checks.problems().filter(problem => problem.rule === rule), [{ rule, where: `site/${file}${line}` }], `${what}: the check names the rule and the place`);
    assert(publish.status === 1 && !fs.existsSync(refused), `${what}: nothing is written to publish`);
    if (before) fs.writeFileSync(target, before); else fs.rmSync(target);
  };
  const text = change => bytes => Buffer.from(change(bytes.toString('utf8')));
  const meta = /  <meta http-equiv="Content-Security-Policy"[^\n]*\n/;

  fault('a page without the policy', 'install.html', text(page => page.replace(meta, '')), 'policy');
  fault('a weaker policy', 'index.html', text(page => page.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")), 'policy');
  fault('the policy after a stylesheet', 'licence.html', text(page => page.replace(meta, '').replace('</head>', `${page.match(meta)[0]}</head>`)), 'policy');
  fault('a script written into a page', 'licence.html', text(page => page.replace('</body>', '<script>document.title = "written in"</script>\n</body>')), 'inline');
  fault('a style written into a page', 'install.html', text(page => page.replace('<main id="main">', '<main id="main" style="margin: 0" title="written in">')), 'inline');
  fault('a handler written into a page', 'index.html', text(page => page.replace('<main id="main">', '<main id="main" onclick="void 0" title="written in">')), 'inline');
  fault('a form', 'licence.html', text(page => page.replace('</main>', '<form action="send" title="written in"></form>\n</main>')), 'inline');
  fault('a picture with a text chunk', 'assets/shots/mods.png', png => {
    const body = Buffer.from('Comment\0taken on a real desk', 'latin1'), kind = Buffer.from('tEXt'), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(body.length); sum.writeUInt32BE(zlib.crc32(Buffer.concat([kind, body])));
    return Buffer.concat([png.subarray(0, png.length - 12), size, kind, body, sum, png.subarray(png.length - 12)]);
  }, 'metadata');
  fault('a brand copy with its export\'s EXIF', 'assets/brand/overseer-logo-256.png', () => fs.readFileSync(path.join(copy, 'docs/design/brand/exports/overseer-logo-256.png')), 'metadata');
  fault('a picture that is not a PNG', 'assets/shots/desk.jpg', () => Buffer.from('ffd8ffe000104a464946', 'hex'), 'kind');
  fault('a file of another kind', 'notes.md', () => Buffer.from('to do\n'), 'kind');
  assert.deepEqual(checks.problems(), [], 'the copy passes again with every fault removed');
  console.log(`PASS site (the tree to publish holds ${site.length} site files and ${own.length} of its own; ${planted} planted faults refused)`);
} catch (error) {
  console.error(error.message);
  console.log('FAIL site');
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
