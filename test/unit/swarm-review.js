// The director's own checkout cannot stand in for the verified combined result.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { review } = require('../../extension/src/swarm-review');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'checked-change-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull } }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Demo');
    git('config', 'user.email', 'demo@example.invalid');
    function save(text) {
      fs.writeFileSync(path.join(root, 'deals.txt'), text + '\n');
      git('add', 'deals.txt');
      git('commit', '-qm', 'Example change');
      return git('rev-parse', 'HEAD');
    }
    const base = save('New');
    const commit = save('Won');
    save('Another change');
    const id = 'sw-example';
    const item = { repo_root: root, base_commit: base, commit, branch: 'integration' };
    const run = { id, status: 'completed', repositories: [{ repo_root: root, source_commit: base }],
      completion: { valid: true, integrated: true, review: item } };
    const client = { async request(name, args) {
      assert.equal(name, 'swarm.get');
      assert.deepEqual(args, { id });
      return run;
    } };
    const result = await review(client, id, commit);
    assert.match(result.diff, /-New\n\+Won/);
    assert(!result.diff.includes('Another change'));
    assert(!JSON.stringify(result).includes(root));
    assert.equal(result.commit, commit);
    await assert.rejects(review(client, id, base));
    await assert.rejects(review(client, id, '--help'));
    run.completion.integrated = false;
    await assert.rejects(review(client, id, commit));
    run.completion.integrated = true;
    run.completion.valid = false;
    await assert.rejects(review(client, id, commit));
    run.completion.valid = true;
    item.base_commit = commit;
    await assert.rejects(review(client, id, commit));
    item.base_commit = base;
    item.repo_root = path.dirname(root);
    await assert.rejects(review(client, id, commit));
    item.repo_root = root;
    let reads = 0;
    await assert.rejects(review({ async request() {
      if (++reads === 2) run.completion.valid = false;
      return run;
    } }, id, commit));
    assert.equal(reads, 2);
    console.log('Swarm review kept the verified revision, refused changed receipts and left the source alone.');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
