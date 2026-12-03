// AC-178: every image the app ships, or points its icon and launch screen at, is one that
// scripts/gen-assets.mjs makes from docs/design/brand/.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const phone = path.join(__dirname, '..', '..');
const repo = path.join(phone, '..');
const generator = fs.readFileSync(path.join(phone, 'scripts', 'gen-assets.mjs'), 'utf8');
/** The files gen-assets.mjs writes, by name: `write('icon.png', …)`. */
const generated = new Set([...generator.matchAll(/\bwrite\('([^']+\.png)'/g)].map((m) => m[1] ?? ''));

/** Every source file of the app (generated tables and tests aside), with its text. */
function sources(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(file);
      } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
        out.push([path.relative(phone, file), fs.readFileSync(file, 'utf8')]);
      }
    }
  };
  for (const dir of ['app', 'src', 'plugins']) walk(path.join(phone, dir));
  out.push(['app.config.ts', fs.readFileSync(path.join(phone, 'app.config.ts'), 'utf8')]);
  return out;
}

describe('the phone uses only Overseer’s own mark (AC-178)', () => {
  it('makes every icon and launch image from the brand files', () => {
    for (const source of ['overseer-app-icon.png', 'overseer-logo.png', 'overseer-icon-flat.png']) {
      expect(generator).toContain(`'${source}'`);
      expect(fs.existsSync(path.join(repo, 'docs', 'design', 'brand', source))).toBe(true);
    }
    expect(generated).toEqual(
      new Set(['icon.png', 'android-icon-foreground.png', 'android-icon-monochrome.png', 'launch-mark-light.png', 'launch-mark-dark.png', 'header-mark-light.png', 'header-mark-dark.png', 'overseer-mark.png']),
    );
    // No other image in assets/: nothing drawn by hand.
    const images = fs.readdirSync(path.join(phone, 'assets')).filter((f) => /\.(png|jpe?g|svg|webp)$/i.test(f));
    expect(new Set(images)).toEqual(generated);
  });

  it('keeps the generated images current with docs/design/brand/', () => {
    const out = execFileSync(process.execPath, [path.join(phone, 'scripts', 'gen-assets.mjs'), '--check'], { cwd: phone, encoding: 'utf8' });
    expect(out).toMatch(/8 files match docs\/design\/brand\//);
  });

  it('points the icon, the adaptive icon and the launch screen at generated files only', () => {
    const config = fs.readFileSync(path.join(phone, 'app.config.ts'), 'utf8');
    const named = [...config.matchAll(/'\.\/assets\/([^']+)'/g)].map((m) => m[1] ?? '').filter((f) => !f.startsWith('fonts/'));
    expect(named.length).toBeGreaterThanOrEqual(5);
    for (const file of named) expect(generated).toContain(file);
  });

  it('shows only generated images wherever the app requires one', () => {
    for (const [file, text] of sources()) {
      for (const m of text.matchAll(/require\('[./]*assets\/([^']+\.png)'\)/g)) {
        expect([file, m[1], generated.has(m[1] ?? '')]).toEqual([file, m[1], true]);
      }
    }
  });
});
