// Native recovery uses actual display frames; no app, daemon or owner monitor is touched.
const assert = require('assert');
const { reachable, clamp, restore } = require('../../standalone/native/geometry.cjs');
const main = { id: 1, scaleFactor: 2, workArea: { x: 0, y: 25, width: 1440, height: 875 } };
const portrait = { id: 2, scaleFactor: 1, workArea: { x: -1080, y: -200, width: 1080, height: 1920 } };
const record = { display: '2', frame: portrait.workArea, scale: 1, bounds: { x: -1000, y: -100, width: 900, height: 1600 } };
assert.deepStrictEqual(restore(record, [main, portrait], main), record.bounds);
const missing = restore(record, [main], main);
assert.ok(missing.x >= 0 && missing.y >= 25 && missing.width <= 1440 && missing.height <= 875);
assert.deepStrictEqual(restore(record, [main, { ...portrait, scaleFactor: 2 }], main), record.bounds,
  'a changed scale must not move an accessible owner window');
// The owner's vertical monitor moved to the other side in Displays settings: the window follows it.
const moved = { ...portrait, workArea: { ...portrait.workArea, x: 2000 } };
assert.deepStrictEqual(restore(record, [main, moved], main), { x: 2080, y: -100, width: 900, height: 1600 },
  'a rearranged but connected saved display gets its window back at the same place inside it');
// macOS renumbered the reconnected portrait display: the one display of the same size is it.
const renumbered = { ...moved, id: 7 };
assert.deepStrictEqual(restore(record, [main, renumbered], main), { x: 2080, y: -100, width: 900, height: 1600 },
  'a renumbered display of the same size is still the saved display');
// Two displays of that size: ambiguous, so the window is not guessed onto either; it recovers to main.
assert.deepStrictEqual(restore(record, [main, renumbered, { ...renumbered, id: 8, workArea: { ...renumbered.workArea, x: 4000 } }], main), missing,
  'an ambiguous display match falls back to the main display');
assert.deepStrictEqual(restore(record, [main, { ...moved, id: 9, workArea: { x: 2000, y: 0, width: 1920, height: 1080 } }], main), missing,
  'with the saved display gone, an inaccessible saved position recovers onto the main display');
// A display that shrank (a lower resolution): the window is kept inside it.
const smaller = { ...portrait, workArea: { x: -900, y: 0, width: 900, height: 1440 } };
const inSmaller = restore({ ...record, bounds: { x: -1000, y: -200, width: 1000, height: 1800 } }, [main, smaller], main);
assert.ok(inSmaller.x >= -900 && inSmaller.x + inSmaller.width <= 0 && inSmaller.y >= 0 && inSmaller.y + inSmaller.height <= 1440, JSON.stringify(inSmaller));
assert.strictEqual(reachable({ x: 1320, y: 820, width: 800, height: 600 }, [main]), true);
assert.strictEqual(reachable({ x: 1321, y: 820, width: 800, height: 600 }, [main]), false);
assert.strictEqual(reachable({ x: 1320, y: 821, width: 800, height: 600 }, [main]), false);
assert.strictEqual(reachable({ x: -1000, y: -100, width: 900, height: 1600 }, [main, portrait]), true);
assert.strictEqual(reachable({ x: -1000, y: -100, width: 900, height: 1600 }, [main]), false);
assert.deepStrictEqual(clamp({ x: -99999, y: 99999, width: 9000, height: 8000 }, main.workArea), main.workArea);
assert.deepStrictEqual(restore({ bounds: { x: NaN } }, [main], main), { x: 0, y: 25, width: 1100, height: 800 });
console.log('standalone display recovery: all passed');
