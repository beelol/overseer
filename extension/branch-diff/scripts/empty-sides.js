// Build-time only: how Monaco's diff provider draws a file with one empty side (pinned Monaco 0.56.0).
// A new file is all added lines and a deleted file all removed lines. Monaco maps the empty side's
// one empty line onto the whole file, drawing a blank changed line beside them. When the text ends
// with a newline, that empty line is its last line: the rest is a pure insertion or deletion.
'use strict';

const EMPTY_ORIGINAL = 'new DetailedLineRangeMapping(new LineRange(1, 2), new LineRange(1, modified.getLineCount() + 1), [';
const WORKER_DIFF = 'const uriKey = JSON.stringify([original.uri.toString(), modified.uri.toString()]);';

const NEW_ENDS = 'modified.getLineCount() > 1 && modified.getLineMaxColumn(modified.getLineCount()) === 1';
const NEW_FILE = `new DetailedLineRangeMapping(${NEW_ENDS} ? new LineRange(1, 1) : new LineRange(1, 2), new LineRange(1, modified.getLineCount() + (${NEW_ENDS} ? 0 : 1)), [`;

const OLD_ENDS = 'original.getLineCount() > 1 && original.getLineMaxColumn(original.getLineCount()) === 1';
const DELETED_FILE = `if (modified.getLineCount() === 1 && modified.getLineMaxColumn(1) === 1) {
            return {
                changes: [
                    new DetailedLineRangeMapping(new LineRange(1, original.getLineCount() + (${OLD_ENDS} ? 0 : 1)), ${OLD_ENDS} ? new LineRange(1, 1) : new LineRange(1, 2), [
                        new RangeMapping(original.getFullModelRange(), modified.getFullModelRange())
                    ])
                ],
                identical: false,
                quitEarly: false,
                moves: [],
            };
        }
        `;

/** Monaco's diffProviderFactoryService.js with both empty sides drawn as pure changes. */
function patchEmptySides(source) {
  if (!source.includes(EMPTY_ORIGINAL)) throw new Error('Monaco changed its empty-original diff: update empty-sides.js');
  if (!source.includes(WORKER_DIFF)) throw new Error('Monaco changed where its diff goes to the worker: update empty-sides.js');

  const newFile = source.replace(EMPTY_ORIGINAL, NEW_FILE);
  return newFile.replace(WORKER_DIFF, DELETED_FILE + WORKER_DIFF);
}

module.exports = { EMPTY_ORIGINAL, WORKER_DIFF, patchEmptySides };
