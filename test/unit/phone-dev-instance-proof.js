const assert = require('assert');

const { validateNativeIsolationProof } = require('../ui/phone-dev-instance-proof');

const proof = {
  source: 'abc123',
  platform: 'ios',
  simulator: {
    name: 'Overseer AC210 1234-deadbeef',
    udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    disposable: true,
  },
  devA: {
    instance: 'dev-a',
    port: 47900,
    fingerprint: '1111111111111111',
    paired: 1,
    sessions: 1,
    displayedRuns: ['run-a'],
    scopedPairingKey:
      'overseer.instance.dev-a.1111111111111111.3132372e302e302e317c3437393030.pairing',
  },
  devB: {
    instance: 'dev-b',
    port: 47901,
    fingerprint: '2222222222222222',
  },
  standard: {
    codeSha256: 'a'.repeat(64),
    before: { fingerprint: '3333333333333333', port: 47841, paired: 0, sessions: 0, devices: [], pairingOpen: true },
    after: { fingerprint: '3333333333333333', port: 47841, paired: 0, sessions: 0, devices: [], pairingOpen: true },
  },
  expected: { devRuns: ['run-a'], standardRuns: ['run-standard-1', 'run-standard-2'] },
};

assert.deepStrictEqual(validateNativeIsolationProof(proof), {
  instance: 'dev-a',
  port: 47900,
  fingerprint: '1111111111111111',
  simulator: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
  displayedRuns: ['run-a'],
  standardCodeUntouched: true,
});

for (const [name, change, message] of [
  ['same port', p => { p.devB.port = p.devA.port; }, /different ports/],
  ['shared simulator', p => { p.simulator.disposable = false; }, /disposable simulator/],
  ['same fingerprint', p => { p.devB.fingerprint = p.devA.fingerprint; }, /different fingerprints/],
  ['wrong namespace', p => { p.devA.scopedPairingKey = p.devA.scopedPairingKey.replace(p.devA.fingerprint, p.devB.fingerprint); }, /scoped pairing/],
  ['standard agent leaked', p => { p.devA.displayedRuns.push('run-standard-1'); }, /standard run/],
  ['dev run missing', p => { p.devA.displayedRuns = []; }, /dev A run/],
  ['standard code consumed', p => { p.standard.after.pairingOpen = false; }, /pairing code/],
  ['standard device changed', p => { p.standard.after.devices.push({ id: 'phone' }); p.standard.after.paired = 1; }, /devices/],
  ['standard session changed', p => { p.standard.after.sessions = 1; }, /sessions/],
]) {
  const changed = structuredClone(proof);
  change(changed);
  assert.throws(() => validateNativeIsolationProof(changed), message, name);
}

console.log('phone dev-instance proof validator tests passed');

const android=structuredClone(proof);android.platform='android';android.simulator={emulatorPins:{'emulator/emulator':'c12c8d72da94cb5abd7f9d2578923d05ff94ea827f0ee593c6e563c96edc0d42','emulator/qemu/darwin-aarch64/qemu-system-aarch64':'8c92acf48adc8e231f1ce90aae4b02464f43dd43a7de0005d74b77c7419ddc48'},adbSha256:'9fdf861259dc807937b13afdd5f053c7fda9f3b7726933fe0e0f45130ecb8dc7',name:'Overseer_AC210_deadbeef',serial:'emulator-5680',udid:'emulator-5680',disposable:true,serverPort:48051,serverControls:{oneDevice:'emulator-5680',usbEnabled:false,mdnsEnabled:false,mdnsAutoConnect:'0',localTransportMaxPort:0}};
android.standard.afterCodeSha256=android.standard.codeSha256;
android.standard.before.deviceCounters=[{id:'fixture-existing',last_counter:7}];android.standard.after.deviceCounters=structuredClone(android.standard.before.deviceCounters);
validateNativeIsolationProof(android);
for(const mutate of [p=>delete p.simulator.emulatorPins,p=>p.simulator.emulatorPins['emulator/emulator']='stale',p=>p.simulator.adbSha256='0'.repeat(64),p=>delete p.simulator.adbSha256,p=>p.simulator.serverPort=5037,p=>p.simulator.serial='owner-phone',p=>p.simulator.serverControls.oneDevice='other',p=>p.simulator.serverControls.usbEnabled=true,p=>delete p.simulator.serverControls.usbEnabled,p=>p.simulator.serverControls.mdnsEnabled=true,p=>delete p.simulator.serverControls.mdnsEnabled,p=>p.simulator.serverControls.mdnsAutoConnect='',p=>p.simulator.serverControls.mdnsAutoConnect='adb-tls-connect',p=>p.simulator.serverControls.localTransportMaxPort=5585,p=>p.standard.afterCodeSha256='b'.repeat(64),p=>p.standard.after.deviceCounters[0].last_counter=8,p=>delete p.standard.after.deviceCounters,p=>p.standard.after.devices.push({id:'foreign'})]){
 const changed=structuredClone(android);mutate(changed);assert.throws(()=>validateNativeIsolationProof(changed));
}
console.log('Android private target and unchanged nonzero standard-counter/code/device proof guards passed');
