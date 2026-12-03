// Signing in an Antigravity account: Overseer opens the Google page agy prints, hands agy the pasted
// code, and never opens another link. `agy` here is a script that prints agy 1.5.21's own words.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { signIn } = require('../../extension/src/antigravity-sign-in');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-agy-sign-in-'));
const LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback';

/** A stand-in agy that prints `link`, then takes the code "good" and no other. */
function agy(link) {
  const program = path.join(root, `agy-${fs.readdirSync(root).length}`);
  fs.writeFileSync(program, `#!/bin/sh
echo "$HOME" > "${root}/home"
printf 'Open this link in a browser to log in with Google:\\n\\n  ${link.replace(/%/g, '%%')}\\n\\nThen paste the authorization code\\n'
read code
[ "$code" = good ]
`, { mode: 0o755 });
  return { program, args: ['acp', '--login'], env: { HOME: '/the/account' } };
}

(async () => {
  const opened = [];
  const open = async link => { opened.push(link); };
  const paste = code => ({ open, askCode: async () => code });

  assert.equal(await signIn(agy(LINK), paste(' good ')), 'signed-in');
  assert.deepEqual(opened, [LINK], 'the sign-in page, exactly as agy printed it');
  assert.equal(fs.readFileSync(path.join(root, 'home'), 'utf8').trim(), '/the/account', "in the account's own folder");

  assert.equal(await signIn(agy(LINK), paste('wrong')), 'failed');
  assert.equal(await signIn(agy(LINK), paste(undefined)), 'cancelled', 'closing the box stops agy');

  assert.equal(await signIn(agy(LINK), { open: async () => false, askCode: () => assert.fail('asked for a code') }), 'failed', 'the page was not opened');

  opened.length = 0;
  const verify = 'https://accounts.google.com/signin/continue?sarp=1';
  const ends = { ...agy(verify), program: '/bin/echo', args: [verify] };
  assert.equal(await signIn(ends, paste('good')), 'failed');
  assert.equal(await signIn({ program: path.join(root, 'missing'), args: [], env: {} }, paste('good')), 'failed');
  assert.deepEqual(opened, [], 'a verification page is never opened');

  console.log('ok antigravity sign-in');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
