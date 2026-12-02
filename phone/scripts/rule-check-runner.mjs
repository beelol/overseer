// Shared execution only; importing suite definitions never seeds files or installs handlers.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const phoneRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function isMain(url) {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)); }
  catch { return false; }
}

function lint() {
  const result = spawnSync('npm', ['run', 'lint', '--silent', '--', '--format', 'json'], {
    cwd: phoneRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.signal || result.status === null) throw new Error('the lint was interrupted: ' + (result.signal || 'no exit status'));
  let files;
  try {
    files = JSON.parse(result.stdout);
  } catch {
    throw new Error(`the lint did not report in JSON:\n${result.stdout}\n${result.stderr}`);
  }
  return { status: result.status, files };
}

export async function runRuleChecks(suites) {
  const label = suites.length === 1 ? suites[0].label : 'phone rules';
  const owned = new Map();
  const roots = new Set(suites.flatMap(suite => suite.probeRoots).map(root => path.resolve(root)));
  const remove = () => {
    const problems = [];
    for (const [root, identity] of [...owned].reverse()) {
      owned.delete(root);
      try {
        const stat = fs.lstatSync(root);
        if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== identity.dev || stat.ino !== identity.ino) {
          throw new Error(`owned probe directory changed: ${root}`);
        }
        fs.rmSync(root, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') problems.push(error.message);
      }
    }
    if (problems.length) throw new Error(problems.join('; '));
  };
  const ownDirectory = root => {
    root = path.resolve(root);
    if (!roots.has(root)) throw new Error('undeclared probe directory');
    fs.mkdirSync(root);
    const stat = fs.lstatSync(root);
    owned.set(root, { dev: stat.dev, ino: stat.ino });
  };
  const interrupt = () => {
    try { remove(); }
    catch (error) { console.error(`${label}: FAILED. ${error.message}`); }
    process.exit(130);
  };
  process.once('SIGINT', interrupt);
  try {
    // Refuse stale/unowned paths before creating any probes. Never delete another run's files.
    for (const root of roots) {
      try {
        fs.lstatSync(root);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      throw new Error('a probe directory from an earlier run exists; remove it and run again');
    }
    const problems = suites.map(() => []);
    let seededError;
    try {
      for (const suite of suites) suite.seed(ownDirectory);
      const seeded = lint();
      for (const [index, suite] of suites.entries()) suite.checkSeeded(seeded, problems[index]);
    } catch (error) {
      seededError = error;
    }
    try { remove(); }
    catch (error) {
      if (seededError) error.message = `${seededError.message}; cleanup: ${error.message}`;
      seededError = error;
    }
    if (seededError) throw seededError;
    // Both original clean-tree assertions consume the same original full npm lint result.
    const clean = lint();
    for (const [index, suite] of suites.entries()) {
      const left = clean.files.filter(entry => entry.errorCount + entry.warningCount > 0);
      if (clean.status !== 0 || left.length > 0) {
        problems[index].push(`the lint does not pass without the violations (${left.length} files with findings)`);
      }
      console.log(`  without the violations the lint ${clean.status === 0 ? 'passes' : 'FAILS'}`);
      await suite.finish(problems[index]);
    }
    return problems.every(list => list.length === 0);
  } catch (error) {
    console.error(`${label}: FAILED. ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return false;
  } finally {
    try { remove(); }
    catch (error) {
      console.error(`${label}: FAILED. ${error.message}`);
      process.exitCode = 1;
    }
    process.removeListener('SIGINT', interrupt);
  }
}
