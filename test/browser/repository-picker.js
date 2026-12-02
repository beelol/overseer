// AC-260 renderer assertions. Native launch, persistence and no system dialog
// remain covered by scenario-composer-friction.js.
const assert = require('node:assert/strict');

module.exports = async function repositoryPicker(page) {
  const repo = page.locator('[data-chip=repo]');
  const search = page.getByRole('combobox', { name: /Search repositories/ });
  const option = label => page.getByRole('option', { name: label });

  await repo.press('Enter');
  await search.waitFor();
  assert(await search.evaluate(input => input === document.activeElement));
  await option(/composer-repo/).waitFor();
  await search.fill('cmpr');
  await option(/composer-repo/).waitFor();
  await search.fill('no-such-repository');
  await page.getByText(/No known repository matches/).waitFor();
  assert.equal(await option(/composer-repo/).count(), 0);
  assert.match(await page.getByRole('option').last().innerText(), /system dialog/i);

  const prefix = '/fixture/elsew';
  const directory = '/fixture/elsewhere/';
  await search.fill(prefix);
  await page.waitForFunction(input => window.messages.some(message =>
    message.type === 'composerPathHints' && message.input === input), prefix);
  await page.evaluate(({ input, path }) => composer.notice({
    kind: 'pathHints', input, hints: [{ path, git: false }],
  }), { input: prefix, path: directory });
  await option(/elsewhere/).waitFor();
  await search.press('Tab');
  assert.equal(await search.inputValue(), directory);

  const added = directory + 'notes-repo';
  await search.fill(added);
  await search.press('Enter');
  assert.deepEqual(await page.evaluate(() => messages.filter(m => m.type === 'composerAddRepo')),
    [{ type: 'composerAddRepo', path: added }]);
  await page.evaluate(() => composer.notice({ kind: 'repoError', message: 'Not a Git repository' }));
  await page.getByText('Not a Git repository', { exact: true }).waitFor();
  await page.evaluate(path => composer.notice({ kind: 'repo', repo: { name: 'notes-repo', path } }), added);
  await search.waitFor({ state: 'hidden' });
  assert(await page.locator('#task').evaluate(input => input === document.activeElement));

  await repo.press('Enter');
  await search.fill('notes');
  await option(/notes-repo/).waitFor();
  await search.press('Escape');
  await search.waitFor({ state: 'hidden' });
  assert(await repo.evaluate(chip => chip === document.activeElement));
  assert.equal(await page.evaluate(() => messages.some(m => m.type === 'composerBrowse')), false);
  console.log('AC-260 browser repository picker PASS');
};
