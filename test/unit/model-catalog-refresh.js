// Metadata requests can finish after a sign-in changes which models the profile can use.
const assert = require('node:assert/strict');
const { ModelDiscovery } = require('../../extension/src/model-discovery');

(async () => {
  const pending = [];
  const account = { id: 'choice', installed: true, harnesses: ['codex'] };
  const discovery = new ModelDiscovery({
    request(method) {
      assert.equal(method, 'auto.models.refresh');
      return new Promise(resolve => pending.push(model => resolve({ catalog: { models: [{ model }] } })));
    },
  });

  const old = discovery.read(account);
  discovery.forget(account.id);
  const replacement = discovery.read(account);
  assert.equal(pending.length, 2, 'a new sign-in needs its own catalog read');
  pending[0]('old');
  await old;
  assert(!discovery.cache.has(account.id), 'old result cannot repopulate cache while the new read is pending');
  assert.equal(discovery.read(account), replacement, 'old completion cannot clear the new pending read');
  pending[1]('replacement');
  await replacement;

  const signedIn = { logged_in: true, installed: true, identity: { account_fingerprint: 'first', plan: 'small' } };
  discovery.statusChanged(account.id, signedIn, { ...signedIn });
  assert.equal((await discovery.read(account)).models[0].id, 'replacement', 'unchanged metadata needs no new read');
  discovery.statusChanged(account.id, signedIn, { ...signedIn, identity: { account_fingerprint: 'second', plan: 'small' } });
  const previous = discovery.read(account);
  assert.equal(pending.length, 3, 'switching desktop logins refreshes even if both were signed in');
  discovery.forget(account.id);
  const current = discovery.read(account);
  pending[3]('current');
  await current;
  pending[2]('previous');
  await previous;
  assert.equal(discovery.cache.get(account.id).models[0].id, 'current', 'late catalog cannot replace newer models');

  discovery.statusChanged(account.id, signedIn, { ...signedIn, logged_in: false });
  assert(!discovery.cache.has(account.id));
  const disabled = discovery.read({ ...account, unusable: 'Off' });
  assert.equal(pending.length, 4, 'disabled accounts are not probed');
  assert.deepEqual((await disabled).models, []);
  console.log('PASS account catalog refresh and out-of-order sign-in changes');
})().catch(error => { console.error(error); process.exitCode = 1; });
