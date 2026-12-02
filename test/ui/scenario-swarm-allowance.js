// Packaged VS Code fixture for observed quota changes; no provider account is used.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix } = require('./harness');

function settleFixtureUsage(home, runId, attemptId, observedMs) {
  const code = `import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
unit, run, attempt, observed = sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5])
rows = db.execute("SELECT window_key FROM shared_booking_windows WHERE work_unit_id=? ORDER BY rowid", (unit,)).fetchall()
assert len(rows) == 2, rows
db.execute("UPDATE shared_booking_windows SET actual_milli=2500,actual_event_seq=(SELECT MAX(seq) FROM events) WHERE work_unit_id=? AND window_key=?", (unit, rows[0][0]))
db.commit()`;
  cp.execFileSync('python3', ['-c', code, path.join(home, 'overseer.sqlite'),
    `swarm/${attemptId}`, runId, attemptId, String(observedMs)]);
}

function seedFixtureAccount(home, observedMs) {
  const code = `import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
observed = int(sys.argv[2])
db.execute("INSERT INTO profiles(id,name,harness,home,is_system,created_ms) VALUES('route-a','Personal fixture','claude',NULL,1,?)", (observed,))
db.execute("INSERT INTO account_shown(profile_id,email,plan,observed_ms) VALUES('route-a','personal@example.com','pro',?)", (observed,))
db.execute("INSERT INTO auto_account_identity(profile_id,fingerprint,generation,observed_ms) VALUES('route-a',?,1,?)", ('a' * 64, observed))
window = lambda name, minutes: {'pool_id':'route-a','bucket_id':name,'window':name,'model':None,'model_family':None,'plan_type':'fixture','used_percent':0.0,'reset_ms':observed + minutes * 60000,'duration_mins':minutes,'observed_ms':observed,'expires_ms':observed + 600000}
snapshot = {'ordinary_usage_allowed':True,'observed_ms':observed,'expires_ms':observed + 600000,'windows':[window('five_hour',300),window('weekly',10080)]}
db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(?,NULL,NULL,'quota_observed','fixture','exact','{}')", (observed,))
seq = db.execute("SELECT last_insert_rowid()").fetchone()[0]
db.execute("INSERT INTO auto_quota_observations(event_seq,pool_id,source,observed_ms,snapshot) VALUES(?,'route-a','fixture/structured',?,?)", (seq, observed, json.dumps(snapshot)))
db.commit()
print(json.dumps({'account_generation':1,'quota_event_seq':seq,'upper_draw_milli':[1000,1000]}))`;
  return JSON.parse(cp.execFileSync('python3', ['-c', code, path.join(home, 'overseer.sqlite'),
    String(observedMs)], { encoding: 'utf8' }));
}

(async () => {
  const s = new Session('swarm-allowance');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  try {
    const repo = makeRepo(path.join(s.root, 'backend'), { dirty: false });
    s.settings({ 'overseer.experimental.swarm': true });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_SWARM_FIXTURE_API: '1', OVERSEER_SHARED_BOOKING_FIXTURE_API: '1',
      OVERSEER_CODEX_PATH: '/nonexistent/codex',
      OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`,
      60000, 'Overseer status bar');
    // The status bar can show before the daemon has opened and migrated its database. The
    // daemon listens only after its schema exists, so an answered request means the seed's
    // tables are there (a loaded Mac once seeded an empty file: "no such table: profiles").
    s.ctl('hello');
    const at = Date.now();
    const sharedBooking = seedFixtureAccount(s.home, at);
    const made = s.ctl('swarm.create', { category: 'Allowance audit',
      objective: 'Audit backend routes', allowed_targets: ['route-a'] });
    s.ctl('swarm.plan', { id: made.id, generation: 1, revision: 0,
      jobs: [{ id: 'route', title: 'Check route', acceptance: 'Evidence', deps: [] }] });
    const snapshot = (time, remaining, confidence = 'exact', ttlMs = 60000) => ({
      version: 1, observed_ms: time, expires_ms: time + ttlMs,
      targets: [{ id: 'route-a', harness: 'claude', profile_id: 'route-a',
        model: 'fixture-model', account_id: 'fixture-a', pool_ids: ['pool-a'],
        capabilities: ['code'], health: 'up', auth: 'ok' }],
      pools: [{ id: 'pool-a', windows: [{ id: 'week', unit: 'points',
        remaining_milli: remaining, protected_milli: 0, reserved_milli: 0,
        confidence, expires_ms: time + ttlMs }] }],
    });
    const observe = (time, remaining, confidence, ttlMs) => s.ctl('swarm.availability.observe', {
      run_id: made.id, now_ms: time, purpose: 'worker', required_capabilities: ['code'],
      estimate_milli: { points: 1000 }, snapshot: snapshot(time, remaining, confidence, ttlMs),
    });
    const admitted = s.ctl('swarm.admit', { run_id: made.id, generation: 1, revision: 1,
      job_id: 'route', target_id: 'route-a', request_id: 'allowance-route', now_ms: at,
      required_capabilities: ['code'], estimate_milli: { points: 1000 }, purpose: 'worker',
      snapshot: snapshot(at, 100000), shared_booking: sharedBooking });
    // Log only approved response fields: the admission bearer token never reaches the evidence.
    const admittedSummary = { status: admitted.status, attempt_id: admitted.attempt_id,
      executor: admitted.executor, target_id: admitted.target_id,
      allocation_milli: admitted.allocation_milli, booked_windows: admitted.booked_windows,
      reservation_windows: admitted.reservation_windows };
    check('the fixture worker is admitted on the reviewed account', admitted.status === 'admitted', admittedSummary);
    settleFixtureUsage(s.home, made.id, admitted.attempt_id, at + 500);
    let capacityState = s.ctl('swarm.get', { id: made.id });
    check('the daemon distinguishes measured and estimated durable usage',
      capacityState.capacity.provider_usage_state === 'mixed' &&
      capacityState.capacity.windows.some(window => window.measured_usage_milli === 2500) &&
      capacityState.capacity.windows.some(window => window.outstanding_estimate_milli === 1000),
      capacityState.capacity);
    check('the newer fixture allowance blocks a worker',
      observe(at + 500, 100000).state === 'eligible' &&
      observe(at + 1000, 500).reason === 'finishing_reserve');
    await cdp.command('Overseer: Refresh');
    await s.openOverseerView();
    await s.clickAgentRow('Allowance audit', { twisty: true });
    await s.clickAgentRow('Capacity', { twisty: true });
    const dropped = await s.agentRows();
    check('Capacity names the selected account and separates measured from estimated usage',
      dropped.some(row => /Target:/.test(row.label) && /Claude Code · Claude Pro · personal@example\.com/.test(row.description)) &&
      dropped.some(row => /Measured usage/.test(row.label) && /2\.5 percentage points/.test(row.description)) &&
      dropped.some(row => /Estimated usage/.test(row.label) && /1 percentage point/.test(row.description)) &&
      dropped.some(row => /Provider usage mixed/.test(row.label)), dropped);
    check('Capacity names the current eligibility constraint',
      dropped.some(row => /Current constraint: eligibility/.test(row.label) &&
        /finishing reserve/.test(row.description)), dropped);
    check('Capacity shows the last observed decrease in native units',
      dropped.some(row => /pool-a · week/.test(row.label) &&
        /0\.5 points.*down 99\.5 points/.test(row.description)) &&
      dropped.some(row => /Last eligibility: blocked/.test(row.label) &&
        /finishing reserve/.test(row.description)), dropped);
    await s.screenshot('allowance-drop');
    check('an estimated provider reading stays explicitly estimated',
      observe(at + 1500, 400, 'estimated').reason === 'estimated_quota_requires_permission');
    await cdp.command('Overseer: Refresh');
    await cdp.waitFor(`(() => {
      const row = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent &&
        r.querySelector('.label-name')?.textContent.trim() === 'pool-a · week');
      return row && /estimated 0\.4 points/.test(row.querySelector('.label-description')?.textContent || '');
    })()`, 10000, 'estimated allowance row');
    const estimated = await s.agentRows();
    check('Capacity visibly labels an estimated allowance',
      estimated.some(row => /pool-a · week/.test(row.label) && /estimated 0\.4 points/.test(row.description)), estimated);
    await s.screenshot('allowance-estimated');
    check('an expired provider reading is retained as stale evidence',
      observe(at + 2000, 300, 'exact', 1).reason === 'finishing_reserve');
    await cdp.command('Overseer: Refresh');
    await cdp.waitFor(`(() => {
      const row = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent &&
        /^pool-a · week/.test(r.querySelector('.label-name')?.textContent.trim() || ''));
      return row && /expired/.test(row.querySelector('.label-name')?.textContent || '');
    })()`, 10000, 'expired allowance row').catch(error => { const g = s.ctl('swarm.get', { id: made.id }); s.note('availability when the row was not expired', { now: Date.now(), availability: g.availability || g.run?.availability || null }); return s.agentRows().then(rows => { s.note('rows when the row was not expired', rows.map(r => [r.label, r.description])); throw error; }); });
    const stale = await s.agentRows();
    check('Capacity visibly marks a stale allowance expired',
      stale.some(row => /pool-a · week.*expired/.test(row.label)), stale);
    await s.screenshot('allowance-expired');
    check('an unknown later balance remains unknown',
      observe(at + 3000, null, 'unknown').reason === 'unknown_quota');
    await cdp.command('Overseer: Refresh');
    await cdp.waitFor(`(() => {
      const row = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent &&
        r.querySelector('.label-name')?.textContent.trim() === 'pool-a · week');
      return row && /unknown/.test(row.querySelector('.label-description')?.textContent || '');
    })()`, 10000, 'updated allowance row');
    const unknown = await s.agentRows();
    check('Capacity shows unknown instead of zero or a fabricated change',
      unknown.some(row => /pool-a · week/.test(row.label) &&
        /unknown/.test(row.description) && !/0 points/.test(row.description)), unknown);
    await s.screenshot('allowance-unknown');
    const joinedEvidence = JSON.stringify({ status: unknown, log: s.log, checks: result.checks });
    check('the joined status and scenario log omit the actual admission credential',
      typeof admitted.token === 'string' && admitted.token.length > 0 &&
      !joinedEvidence.includes(admitted.token) && !/"token"\s*:/.test(joinedEvidence),
      { credential_present_in_source_response: typeof admitted.token === 'string', evidence_contains_credential: false });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
