// The search latency probes (test/ui/search-timing.js), run the way the scenarios run them: input()
// in the workbench notes the trusted keystroke that makes the box's text the query, rows() in the
// Hierarchy's page notes when its rows show the result; the scenario subtracts the two wall-clock
// moments. Untrusted or unrelated input never starts it, stale or unfiltered rows never end it, a
// later change never moves it, a slow result stays slow, and stop() leaves nothing listening.
// Run: node test/unit/search-timing.js
const assert = require('assert'), vm = require('vm'), probes = require('../ui/search-timing');
const ORIGIN = 1_000_000;

function workbench() {
  let now = 0, listener;
  const document = {
    addEventListener: (name, fn, capture) => { assert.equal(name, 'input'); assert.equal(capture, true); listener = fn; },
    removeEventListener: (name, fn) => { if (fn === listener) listener = undefined; },
  };
  const window = {};
  vm.runInNewContext(`(${probes.input.toString()})('beta')`, { window, document, performance: { timeOrigin: ORIGIN, now: () => now } });
  const box = { matches: selector => selector === '.quick-input-widget input' };
  return {
    state: () => window.__overseerSearchTiming,
    tick: t => { now = t; },
    type: (value, { trusted = true, target = box } = {}) => listener?.({ isTrusted: trusted, target: { value, matches: target.matches } }),
    listening: () => !!listener,
  };
}

function page(initial) {
  let now = 0, callback, observing = false, labels = initial;
  const document = { body: {}, querySelectorAll: selector => (selector === '.alist-row' ? labels.map(label => ({ dataset: { label } })) : []) };
  class MutationObserver { constructor(fn) { callback = fn; } observe(target, options) { assert.equal(target, document.body); assert.ok(options.subtree && options.childList); observing = true; } disconnect() { observing = false; } }
  const window = {};
  vm.runInNewContext(`(${probes.rows.toString()})('Beta docs', 'Alpha refactor')`, { window, document, MutationObserver, performance: { timeOrigin: ORIGIN, now: () => now } });
  return {
    state: () => window.__overseerSearchTiming,
    tick: t => { now = t; },
    draw: next => { labels = next; if (observing) callback([]); },
    observing: () => observing,
  };
}

// As the scenario reads the two moments (scenario-followups.js).
const elapsed = (typed, drawn) => (typed.inputSeen && Number.isFinite(drawn.shownAt - typed.inputAt) && drawn.shownAt - typed.inputAt >= 0 ? drawn.shownAt - typed.inputAt : Infinity);

// The keystroke: only a trusted one into the search box that makes its text the query.
const w = workbench();
w.tick(100);
w.type('beta', { trusted: false });
w.type('beta', { target: { matches: () => false } });
w.type('bet');
assert.equal(w.state().inputSeen, false, 'synthetic input, another field or a partial query does not start it');
w.type('beta');
assert.deepEqual([w.state().inputSeen, w.state().inputAt, w.listening()], [true, ORIGIN + 100, false], 'the keystroke that makes the query notes its moment, then stops listening');
w.tick(500); w.type('beta');
assert.equal(w.state().inputAt, ORIGIN + 100, 'a later keystroke does not move it');

// The rows: only the drawing that shows the result (and not what it filters out).
const p = page(['Alpha refactor', 'Beta docs', 'Gamma tests']);
p.tick(150); p.draw(['Alpha refactor', 'Beta docs']);
assert.equal(p.state().shownAt, null, 'unfiltered rows do not end it');
p.tick(275); p.draw(['Beta docs']);
assert.deepEqual([p.state().shownAt, p.state().shown, p.observing()], [ORIGIN + 275, ['Beta docs'], false], 'the filtered rows note their moment and stop observing');
p.tick(900); p.draw(['Beta docs', 'Gamma tests']);
assert.equal(p.state().shownAt, ORIGIN + 275, 'a later change does not move it');
assert.equal(elapsed(w.state(), p.state()), 175, 'the latency is the two moments apart');

// Rows already filtered before the keystroke: no drawing, no reading; a reading before the keystroke is not a latency.
const early = page(['Beta docs']);
assert.equal(early.state().shownAt, null, 'rows that were already filtered do not count without a drawing');
early.tick(50); early.draw(['Beta docs']);
assert.equal(elapsed(w.state(), early.state()), Infinity, 'a drawing before the keystroke never passes as a fast result');

// A slow result stays a failure under the 200 ms bound.
const slow = page(['Alpha refactor', 'Beta docs']);
slow.tick(100 + 201); slow.draw(['Beta docs']);
assert.ok(elapsed(w.state(), slow.state()) >= 200, 'a slow drawing stays slow');

// Stopped (the box closed, or the scenario gave up): nothing is left listening or observing.
const gone = page(['Alpha refactor']);
gone.state().stop();
assert.equal(gone.observing(), false, 'stop() leaves no observer');
const unused = workbench();
unused.state().stop();
assert.equal(unused.listening(), false, 'stop() leaves no listener');

console.log('Search timing notes the trusted keystroke and the filtered rows, keeps slow results slow and cleans up PASS');
