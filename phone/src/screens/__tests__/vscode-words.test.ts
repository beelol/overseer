/**
 * The phone's copies of what the Mac's Overseer says outside `phone/model`: the New Agent title
 * and the review and pull request sentences. Each is compared with the extension's own module, or,
 * where the sentence is written inside a dialog call, with the file it is said in, so a change on
 * the Mac fails here instead of drifting.
 */
import fs from 'node:fs';
import path from 'node:path';

import { titleFor } from '@/screens/new/form';
import { WORDS } from '@/screens/review/words';

const repoRoot = path.resolve(__dirname, '../../../..');
const extension = (file: string): string => path.join(repoRoot, 'extension', file);
const source = (file: string): string => fs.readFileSync(extension(file), 'utf8');

describe('the New Agent title', () => {
  const { titleLine } = require(extension('src/shared/task-title.js')) as { titleLine(prompt: string): string };
  const long = 'Refactor the review panel so that every changed file shows its counts, and the tree folds';
  const cases = [
    '', '\n\n', 'Fix the login bug', '  spaced   out   words  ', '\n\nsecond line first\nthird', long,
    `${'a'.repeat(70)}`, `${'word '.repeat(5)}${'b'.repeat(40)} end`, 'Ends at the cut, with a comma, right here at sixty char,s and on',
    'Unicode: café naïve — résumé, and more words to pass the sixty character limit here',
  ];
  it.each(cases)('is the Mac’s for %j', (task) => {
    expect(titleFor(task)).toBe(titleLine(task));
  });
});

describe('the review and pull request sentences', () => {
  const said: [string, string][] = [
    ['src/review.js', WORDS.changes.compareWith],
    ['src/review.js', WORDS.changes.branchToCompare],
    ['src/pull-request.js', WORDS.pr.unavailable],
    ['src/pull-request.js', WORDS.pr.nothingMerged],
  ];
  it.each(said)('%s says %j', (file, words) => {
    expect(source(file)).toContain(words);
  });

  it('says an open pull request as the Mac does', () => {
    expect(source('src/pull-request.js')).toContain('`Pull request #${pr.number} is open.`');
    expect(WORDS.pr.isOpen(42)).toBe('Pull request #42 is open.');
  });
});
