const assert = require('assert');

function deviceIds(devices) {
  return (devices || []).map(device => device.id).sort();
}

/**
 * Checks the structured half of AC-210's native proof. The Maestro flow proves what the
 * simulator rendered; this keeps the daemon and launch invariants beside that screenshot.
 */
function validateNativeIsolationProof(proof) {
  assert.ok(['ios','android'].includes(proof.platform),'proof must name a native simulator platform');
  assert.match(proof.source || '', /^[0-9a-f]{6,40}$/, 'the source commit is recorded');
  assert.strictEqual(proof.simulator?.disposable, true, 'the proof uses a disposable simulator');
  if(proof.platform==='android'){
    assert.match(proof.simulator?.name||'',/^Overseer_AC210_[a-f0-9]{8,16}$/,'unique disposable Android AVD');
    assert.match(proof.simulator?.serial||'',/^emulator-[0-9]+$/,'exact Android serial');
    assert.strictEqual(proof.simulator.udid,proof.simulator.serial);
    assert.ok(Number.isInteger(proof.simulator.serverPort)&&proof.simulator.serverPort>=1024&&proof.simulator.serverPort<=65534&&proof.simulator.serverPort!==5037,'private ADB endpoint');
    assert.strictEqual(proof.simulator.serverControls?.oneDevice,proof.simulator.serial);
    assert.strictEqual(proof.simulator.adbSha256,'9fdf861259dc807937b13afdd5f053c7fda9f3b7726933fe0e0f45130ecb8dc7');
    assert.deepStrictEqual(proof.simulator.emulatorPins,{'emulator/emulator':'c12c8d72da94cb5abd7f9d2578923d05ff94ea827f0ee593c6e563c96edc0d42','emulator/qemu/darwin-aarch64/qemu-system-aarch64':'8c92acf48adc8e231f1ce90aae4b02464f43dd43a7de0005d74b77c7419ddc48'});
    if(proof.artifactReuse){
      assert.strictEqual(proof.artifactReuse.apkSha256,'9e63c6a78d86a722e299f9387b0377a8dcbd79561f202de8c025686cefcaecef');
      assert.strictEqual(proof.artifactReuse.daemonSha256,'0938da77658202d97be67f22c79a66ae8c8cd74ae4d30d9ba6401da7671b2202');
      assert.strictEqual(proof.artifactReuse.tuiType,'Mach-O 64-bit little-endian');
      assert.strictEqual(proof.artifactReuse.tuiQualification,'unqualified copy-only; never executed');
      assert.strictEqual(proof.artifactReuse.noDriverTuiCommand,true);
      assert.ok(proof.artifactReuse.driverLaunchTrace.length>=3,'actual dev up/phone commands retained');
      assert.ok(proof.artifactReuse.driverLaunchTrace.every(x=>!x.args.some(a=>String(a).includes('overseer-tui'))),'no TUI command in driver trace');
    }
    assert.strictEqual(proof.simulator.serverControls?.usbEnabled,false);
    assert.strictEqual(proof.simulator.serverControls?.mdnsEnabled,false);
    assert.strictEqual(proof.simulator.serverControls?.mdnsAutoConnect,'0');
    assert.strictEqual(proof.simulator.serverControls?.localTransportMaxPort,0);
    assert.ok(Array.isArray(proof.standard.before.deviceCounters)&&Array.isArray(proof.standard.after.deviceCounters),'private standard counters are captured');
    for(const row of [...proof.standard.before.deviceCounters,...proof.standard.after.deviceCounters])assert.ok(typeof row.id==='string'&&Number.isSafeInteger(row.last_counter)&&row.last_counter>=0,'valid standard counter observation');
    assert.deepStrictEqual(proof.standard.after.deviceCounters,proof.standard.before.deviceCounters,'standard device counters unchanged');
    assert.strictEqual(proof.standard.afterCodeSha256,proof.standard.codeSha256,'standard code identity unchanged');
    assert.deepStrictEqual(proof.standard.after.devices,proof.standard.before.devices,'whole standard device records unchanged');
  }else{
    assert.match(proof.simulator?.name || '', /^Overseer AC210 /, 'the disposable simulator has a test-only name');
    assert.match(proof.simulator?.udid || '', /^[0-9A-F-]{36}$/i, 'the exact disposable simulator UDID is recorded');
  }
  assert.strictEqual(proof.devA.instance, 'dev-a');
  assert.strictEqual(proof.devB.instance, 'dev-b');
  assert.notStrictEqual(proof.devA.port, proof.devB.port, 'dev A and dev B use different ports');
  assert.notStrictEqual(proof.devA.fingerprint, proof.devB.fingerprint, 'dev A and dev B use different fingerprints');
  assert.match(proof.devA.fingerprint, /^[0-9a-f]{16}$/);
  assert.match(proof.devB.fingerprint, /^[0-9a-f]{16}$/);
  assert.ok(
    proof.devA.scopedPairingKey?.startsWith(`overseer.instance.dev-a.${proof.devA.fingerprint}.`) &&
      proof.devA.scopedPairingKey.endsWith('.pairing'),
    'the app stored a scoped pairing under dev A and dev A’s fingerprint',
  );
  assert.ok(proof.devA.paired >= 1 && proof.devA.sessions === 1, 'dev A owns the paired, connected simulator session');

  const displayed = new Set(proof.devA.displayedRuns || []);
  for (const run of proof.expected.devRuns || []) assert.ok(displayed.has(run), `the dev A run ${run} is displayed`);
  for (const run of proof.expected.standardRuns || []) assert.ok(!displayed.has(run), `the standard run ${run} is not displayed`);

  assert.match(proof.standard.codeSha256 || '', /^[0-9a-f]{64}$/, 'the standard pairing code identity is recorded as a hash');
  assert.strictEqual(proof.standard.before.pairingOpen, true, 'the standard pairing code is open before dev A pairs');
  assert.strictEqual(proof.standard.after.pairingOpen, true, 'the standard pairing code stays open after dev A pairs');
  assert.strictEqual(proof.standard.after.fingerprint, proof.standard.before.fingerprint, 'the standard fingerprint is unchanged');
  assert.strictEqual(proof.standard.after.port, proof.standard.before.port, 'the standard port is unchanged');
  assert.deepStrictEqual(deviceIds(proof.standard.after.devices), deviceIds(proof.standard.before.devices), 'the standard devices are unchanged');
  assert.strictEqual(proof.standard.after.paired, proof.standard.before.paired, 'the standard paired count is unchanged');
  assert.strictEqual(proof.standard.after.sessions, proof.standard.before.sessions, 'the standard sessions are unchanged');

  return {
    instance: proof.devA.instance,
    port: proof.devA.port,
    fingerprint: proof.devA.fingerprint,
    simulator: proof.simulator.udid,
    displayedRuns: [...proof.devA.displayedRuns],
    standardCodeUntouched: true,
  };
}

module.exports = { validateNativeIsolationProof };
