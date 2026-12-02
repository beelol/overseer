// Real fixture Git main plus a local gh metadata boundary; never a GitHub job.
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const { pathToFileURL } = require('node:url');
const { verifyMain } = require('../../scripts/deploy-verify');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-deploy-verify-'));
const repo = path.join(root, 'repo'), remote = path.join(root, 'remote.git');
const git = (...args) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let failures = 0;
function check(name, fn) { try { fn(); console.log('ok', name); } catch (error) { failures++; console.error('FAIL', name, error.stack); } }
try {
  fs.mkdirSync(repo); git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@localhost'); git('config', 'commit.gpgsign', 'false');
  cp.execFileSync('git', ['init', '-q', '--bare', remote]); git('remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(repo, 'file'), 'one'); git('add', 'file'); git('commit', '-qm', 'one'); git('push', '-q', 'origin', 'main');
  const commit = git('rev-parse', 'HEAD'), statusFile = path.join(root, 'status.json'), calls = path.join(root, 'calls.jsonl'), gh = path.join(root, 'gh');
  fs.writeFileSync(gh, '#!' + process.execPath + '\n' + `require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2))+'\\n'); process.stdout.write(require('fs').readFileSync(${JSON.stringify(statusFile)}));`, { mode: 0o700 });
  const options = { repo, commit, githubRepo: 'fixture/overseer', gh };
  const status = (statuses, sha = commit) => fs.writeFileSync(statusFile, JSON.stringify({ sha, statuses }));
  const entry = (id, state, context = 'overseer/local-verification') => ({ id, state, context, target_url: 'https://github.com/fixture/overseer', creator: { login: 'fixture' } });
  check('exact latest manual success yields an attributable receipt', () => {
    status([entry(2, 'success')]); const receipt = verifyMain(options);
    assert.equal(receipt.commit, commit); assert.equal(receipt.status_id, 2); assert.equal(receipt.context, 'overseer/local-verification');
    assert.ok(JSON.parse(fs.readFileSync(calls, 'utf8').trim().split('\n').pop())[1].endsWith(`/commits/${commit}/status?per_page=100`));
  });
  check('missing or unrelated verification is never green', () => {
    for (const entries of [[], [entry(1, 'success', 'unrelated')]]) { status(entries); assert.throws(() => verifyMain(options), /verification.*missing/i); }
  });
  check('latest pending or red result wins over older success', () => {
    for (const state of ['pending', 'failure', 'error']) { status([entry(1, 'success'), entry(3, state)]); assert.throws(() => verifyMain(options), new RegExp('verification.*' + state, 'i')); }
  });
  check('another commit cannot authorize this deployment', () => {
    status([entry(4, 'success')], '0'.repeat(40)); assert.throws(() => verifyMain(options), /commit.*mismatch/i);
  });
  check('malformed metadata refuses', () => {
    fs.writeFileSync(statusFile, '{}'); assert.throws(() => verifyMain(options), /invalid.*verification/i);
    fs.writeFileSync(statusFile, 'not json'); assert.throws(() => verifyMain(options), /verification/i);
  });
  const shallowRepo = path.join(root, 'shallow');
  cp.execFileSync('git', ['clone', '-q', '--depth=1', '--branch', 'main', pathToFileURL(remote).href, shallowRepo]);
  check('moving main invalidates the old authorization', () => {
    status([entry(5, 'success')]); fs.writeFileSync(path.join(repo, 'file'), 'two'); git('commit', '-qam', 'two'); git('push', '-q', 'origin', 'main');
    assert.throws(() => verifyMain(options), /main.*changed/i);
  });
  check('shallow updater follows exact main without deepening and retains prior source', () => {
    const next = git('rev-parse', 'HEAD');
    const shallow = (...args) => cp.execFileSync('git', args, { cwd: shallowRepo, encoding: 'utf8' }).trim();
    status([entry(6, 'success')], next);
    const receipt = verifyMain({ ...options, repo: shallowRepo, commit: next });
    assert.equal(receipt.commit, next);
    assert.equal(shallow('rev-parse', '--is-shallow-repository'), 'true');
    assert.equal(shallow('rev-list', '--count', 'origin/main'), '1');
    assert.equal(shallow('diff', '--name-only', commit, next), 'file');
  });
  check('invalid commit and repository identifiers refuse before running commands', () => {
    assert.throws(() => verifyMain({ ...options, commit: '--all' }), /invalid.*commit/i);
    assert.throws(() => verifyMain({ ...options, githubRepo: '../other' }), /invalid.*repository/i);
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
process.exitCode = failures ? 1 : 0;
