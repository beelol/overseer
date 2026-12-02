'use strict';
// Local, private receipts for test output only. Never record argv/environment.
const fs = require('fs');
const path = require('path');
const MAX_CAPTURE = 256 * 1024 * 1024;
const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value || '', 'utf8');

function failureLines(value) {
  const lines = String(value).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const passing = line => /^\s*test .+ \.\.\. (?:ok|ignored)\s*$/.test(line)
    || /^\s*(?:ok\s+\d+|[✓✔])\b/.test(line);
  const chosen = [];
  const add = index => {
    const line = lines[index];
    if (line && line.trim() && !passing(line) && !chosen.includes(index)) chosen.push(index);
  };
  // Test identities come first even after arbitrarily many passing error-named tests.
  lines.forEach((line, index) => {
    if (/^\s*test .+ \.\.\. FAILED\s*$/.test(line)
      || /^\s*(?:(?:FAIL|LEAK-FAIL|LEAK|TIMEOUT|EXECFAIL)(?:\s|:)|not ok\s+\d+|[✗×✕✖])/.test(line)) add(index);
  });
  lines.forEach((line, index) => {
    if (/\bpanicked at\b|^\s*(?:AssertionError|assertion (?:failed|`.+` failed)|error(?:\[|:)|npm (?:ERR!|error)|Error:|ERROR(?:\s|:))/.test(line)) {
      // Rust assertion values and source location are adjacent to the panic.
      for (let i = index; i < Math.min(lines.length, index + 5); i++) add(i);
    }
  });
  lines.forEach((line, index) => {
    if (/^\s*(?:failures:|---- .+ (?:stdout|stderr) ----|test result: FAILED)/.test(line)) add(index);
  });
  if (!chosen.length) {
    // Unknown tool format: keep a bounded tail rather than silently print nothing.
    for (let i = Math.max(0, lines.length - 12); i < lines.length; i++) add(i);
  }
  return chosen.slice(0, 12).map(index => lines[index].slice(0, 200));
}

function capture(limit = MAX_CAPTURE) {
  let retained = 0, truncated = false;
  const streams = { stdout: [], stderr: [] };
  return {
    add(stream, value) {
      const chunk = bytes(value), keep = Math.min(chunk.length, limit - retained);
      if (keep) streams[stream].push(Buffer.from(chunk.subarray(0, keep)));
      retained += keep;
      truncated ||= keep < chunk.length;
    },
    result() {
      return { stdout: Buffer.concat(streams.stdout), stderr: Buffer.concat(streams.stderr), captureTruncated: truncated };
    },
  };
}

function privateDirectory(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700
    || (process.getuid && stat.uid !== process.getuid())) {
    throw Object.assign(new Error('unsafe evidence directory'), { code: 'EACCES' });
  }
}

function createEvidence(root, run, { required = false } = {}) {
  let runDir, setupError, sequence = 0;
  try {
    if (!/^[a-zA-Z0-9_-]+$/.test(run)) throw Object.assign(new Error('invalid run'), { code: 'EINVAL' });
    const base = path.join(root, '.test-all-logs');
    privateDirectory(base);
    runDir = path.join(base, run);
    // A run is exclusive; do not reuse/overwrite evidence from a prior process.
    fs.mkdirSync(runDir, { mode: 0o700 });
  } catch (error) {
    if (required) throw error;
    setupError = error.code || 'EIO';
  }
  const save = (name, result, limit = MAX_CAPTURE) => {
    const bounded = capture(limit);
    bounded.add('stdout', result.stdout);
    bounded.add('stderr', result.stderr);
    const streams = bounded.result();
    const metadata = {
      stage: name, started_ms: result.startedMs ?? null, finished_ms: result.finishedMs ?? null,
      status: result.status ?? null, signal: result.signal || null,
      spawn_error: result.error ? (result.error.code || 'UNKNOWN') : null,
      capture_complete: !result.captureTruncated && !streams.captureTruncated && !result.error && !result.signal,
      stdout_bytes: streams.stdout.length, stderr_bytes: streams.stderr.length,
    };
    let dir;
    try {
      if (setupError) throw Object.assign(new Error('evidence unavailable'), { code: setupError });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64) || 'stage';
      dir = path.join(runDir, `${String(++sequence).padStart(3, '0')}-${slug}`);
      fs.mkdirSync(dir, { mode: 0o700 });
      fs.writeFileSync(path.join(dir, 'stdout.log'), streams.stdout, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'stderr.log'), streams.stderr, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      return { saved: true, path: dir, ...metadata };
    } catch (error) {
      // Keep running stages so the existing leftovers/lock cleanup still happens.
      return { saved: false, path: dir || runDir || null, evidence_error: error.code || 'EIO', ...metadata };
    }
  };
  const active = new Set();
  // Async children may be stopped while their `close` callbacks are still pending.
  // Persist each received chunk now, independently of the bounded summary in memory.
  save.start = (name, startedMs, limit = MAX_CAPTURE) => {
    const captured = capture(limit), handles = {}, counts = { stdout: 0, stderr: 0 };
    let dir, ownedDir = false, evidenceError, receipt;
    const failed = error => { evidenceError ||= error.code || 'EIO'; };
    const close = () => {
      for (const stream of Object.keys(handles)) {
        try { fs.closeSync(handles[stream]); } catch (error) { failed(error); }
        delete handles[stream];
      }
    };
    try {
      if (setupError) throw Object.assign(new Error('evidence unavailable'), { code: setupError });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64) || 'stage';
      dir = path.join(runDir, `${String(++sequence).padStart(3, '0')}-${slug}`);
      fs.mkdirSync(dir, { mode: 0o700 });
      ownedDir = true;
      for (const stream of ['stdout', 'stderr']) {
        handles[stream] = fs.openSync(path.join(dir, `${stream}.log`), 'wx', 0o600);
      }
    } catch (error) { failed(error); close(); }
    const stage = {
      add(stream, value) {
        if (receipt) return; // Cancellation has already sealed this interrupted stage.
        captured.add(stream, value);
        const chunk = bytes(value);
        if (handles[stream] === undefined) return;
        try {
          let offset = 0;
          while (offset < chunk.length) {
            const written = fs.writeSync(handles[stream], chunk, offset, chunk.length - offset);
            if (!written) throw Object.assign(new Error('evidence write made no progress'), { code: 'EIO' });
            offset += written;
            counts[stream] += written;
          }
        } catch (error) { failed(error); close(); }
      },
      result: () => captured.result(),
      finish(result) {
        if (receipt) return receipt;
        close();
        const streams = captured.result();
        const metadata = {
          stage: name, started_ms: startedMs ?? null, finished_ms: result.finishedMs ?? null,
          status: result.status ?? null, signal: result.signal || null,
          spawn_error: result.error ? (result.error.code || 'UNKNOWN') : null,
          capture_complete: !streams.captureTruncated && !result.error && !result.signal && !evidenceError,
          stdout_bytes: counts.stdout, stderr_bytes: counts.stderr,
        };
        try {
          if (!ownedDir) throw Object.assign(new Error('evidence unavailable'), { code: evidenceError || 'EIO' });
          fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
            ...metadata, ...(evidenceError ? { evidence_error: evidenceError } : {}),
          }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        } catch (error) { failed(error); }
        receipt = {
          saved: !evidenceError, path: dir || runDir || null, ...metadata,
          ...(evidenceError ? { evidence_error: evidenceError, capture_complete: false } : {}),
        };
        active.delete(stage);
        return receipt;
      },
    };
    active.add(stage);
    return stage;
  };
  save.cancel = signal => [...active].map(stage => stage.finish({ signal, finishedMs: Date.now() }));
  return save;
}

function diagnostics(result, receipt) {
  const lines = [];
  if (result.error) lines.push(`spawn/capture error: ${result.error.code || 'UNKNOWN'}`);
  if (result.signal) lines.push(`terminated by ${result.signal}`);
  if (!receipt.capture_complete) lines.push('capture incomplete; inspect retained raw output');
  if (!receipt.saved) lines.push(`raw evidence unavailable: ${receipt.evidence_error}`);
  lines.push(...failureLines(String(result.stdout || '') + String(result.stderr || '')));
  if (receipt.path) lines.push(`raw logs: ${receipt.path}`);
  return lines.map(line => `    ${line}`).join('\n');
}
function recentUiDurations(root, currentRun) {
  const base = path.join(root, '.test-all-logs');
  const durations = new Map();
  let runs;
  try { runs = fs.readdirSync(base, { withFileTypes: true }); }
  catch { return durations; }
  const timestamp = name => {
    const stamp = name.split('-')[2];
    return /^\d{10}$/.test(stamp) ? Number(stamp) * 1000 : parseInt(stamp, 36);
  };
  const recent = runs.filter(entry => entry.isDirectory() && entry.name !== currentRun && /^ta-\d+-[a-z0-9]+$/.test(entry.name))
    .sort((a, b) => timestamp(b.name) - timestamp(a.name));
  let usableRuns = 0;
  for (const run of recent) {
    let usable = false;
    const dir = path.join(base, run.name);
    let stages;
    try { stages = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const stage of stages) {
      if (!stage.isDirectory() || !/^\d+-ui-/.test(stage.name)) continue;
      try {
        const receipt = JSON.parse(fs.readFileSync(path.join(dir, stage.name, 'result.json'), 'utf8'));
        const name = /^UI ([a-z0-9-]+)$/.exec(receipt.stage)?.[1];
        const { started_ms: started, finished_ms: finished } = receipt;
        // A completed failing scenario also occupied its worker. Use that time
        // to order the next run, while ignoring interrupted or incomplete runs.
        if (name && Number.isInteger(receipt.status) && receipt.status >= 0 && receipt.capture_complete &&
            Number.isSafeInteger(started) && Number.isSafeInteger(finished) && finished > started) {
          usable = true;
          if (!durations.has(name)) durations.set(name, finished - started);
        }
      } catch { /* Retained evidence is advisory; always run the current scenario. */ }
    }
    if (usable && ++usableRuns === 3) break;
  }
  return durations;
}

module.exports = { createEvidence, failureLines, capture, diagnostics, recentUiDurations };
