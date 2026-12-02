// Opt-in qualification of the already-built private Android artifacts. This is
// deliberately exact: unknown/stale inputs refuse rather than starting a build.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fail = text => { throw new Error(`Private Android artifact: ${text}`); };
export const REVIEWED_ANDROID_TOOLS=Object.freeze({'platform-tools/adb':'9fdf861259dc807937b13afdd5f053c7fda9f3b7726933fe0e0f45130ecb8dc7','emulator/emulator':'c12c8d72da94cb5abd7f9d2578923d05ff94ea827f0ee593c6e563c96edc0d42','emulator/qemu/darwin-aarch64/qemu-system-aarch64':'8c92acf48adc8e231f1ce90aae4b02464f43dd43a7de0005d74b77c7419ddc48'});
export const REVIEWED_ANDROID_ARTIFACT = Object.freeze({
  apk: '9e63c6a78d86a722e299f9387b0377a8dcbd79561f202de8c025686cefcaecef',
  daemon: '0938da77658202d97be67f22c79a66ae8c8cd74ae4d30d9ba6401da7671b2202',
  tui: '972a11f9f354ca37d8140337e4fc33784165db782f58ae2966b8b65888619028',
  nativeTree: '2b807e5663a23ffc124ee0f98075d28705278fc9c2a1dac09caf99d0b939ca0a',
  lock: '1923d0e6859290c5cc6d756a1548e5e8310f49ec27e8496b6c0def7b570ea7ee',
  launchHelper: '5a3c6574ee897ebd2b9b51349653af55631ac49c6ce2a76fb1387e32d9edbab8',
  buildSource: '43279ace8d830422f8b521eabe6192d1fdb1614a',
  nativeProject: {
    'app/build.gradle': 'a68f5e67c0fd0e4d769c8657b6bfaa69eb368e5d1152240b2b2af3475784dc5b',
    'build.gradle': 'bdb916d3fe7085c9e9f3bb45bd5eacb97f5d2c5a2b2af965642f7d904739ca68',
    'settings.gradle': 'f6362aba3b7e66f23f00a8f5b00f4d4b7d60c86c318240f3b9ecc3f5639c038d',
    'gradle.properties': '6cb8f15b6733508002321bd57f1bc53a936066c38f606132c01fffe8421b5650',
    'gradle/wrapper/gradle-wrapper.properties': '40c4ac801fa3d3029cc46957c91216f9fcff52a05a011a0579357bae3dc4c441',
  },
});
function lexicalRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) !== root || path.dirname(root) !== '/private/tmp' || !/^ovs-android-ac210-[A-Za-z0-9_-]+$/.test(path.basename(root))) fail('lexical private artifact root required');
  return root;
}
function selectorRoot(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.resolve(file) !== file || !file.startsWith('/private/tmp/')) fail('absolute resolved private receipt required');
  const root=lexicalRoot(path.join('/private/tmp',file.split('/')[3]||''));
  if (!file.startsWith(root+path.sep)) fail('receipt must be inside its private root');
  return root;
}
function ownedRoot(root) {
  lexicalRoot(root); // Establish authority before even realpath/stat touches disk.
  if (fs.realpathSync(root) !== root) fail('canonical private artifact root required');
  const st = fs.statSync(root);
  if (st.uid !== process.getuid() || (st.mode & 0o077) || !st.isDirectory()) fail('owned private artifact root required');
  regular(path.join(root, 'OWNED-PREP'), root);
}
function regular(file, root) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.uid !== process.getuid() || !file.startsWith(root + path.sep) || fs.realpathSync(file) !== file) fail('foreign or symlink artifact refused');
  return st;
}
function git(repo, args) {
  return execFileSync('/usr/bin/git', args, { cwd: repo, encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).trimEnd();
}
const nativePath = file => !file.startsWith('phone/scripts/') && !file.startsWith('phone/e2e/');
export function nativeSourceTree(repo) {
  const lines = git(repo, ['ls-tree', '-r', 'HEAD', '--', 'phone']).split('\n').filter(line => line && nativePath(line.split('\t')[1]));
  return crypto.createHash('sha256').update(lines.join('\n') + '\n').digest('hex');
}
// The explicit policy argument lets small fixture tests exercise this real
// validator; launchers always call qualifiedAndroidArtifact with the fixed policy.
export function verifyAndroidArtifact(receiptFile, repo, policy = REVIEWED_ANDROID_ARTIFACT) {
  const authorityRoot=selectorRoot(receiptFile);
  if (repo !== path.join(authorityRoot,'repo')) fail('receipt belongs to another checkout');
  ownedRoot(authorityRoot);
  const stat = regular(receiptFile,authorityRoot);
  if (stat.size > 16384) fail('bounded regular receipt required');
  const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  lexicalRoot(receipt.root);
  if (receipt.root !== authorityRoot || fs.realpathSync(repo) !== repo) fail('receipt belongs to another checkout');
  if (receipt.v !== 1 || receipt.architecture !== 'arm64-v8a' || receipt.buildSource !== policy.buildSource || receipt.sourceHead !== git(repo, ['rev-parse', 'HEAD'])) fail('stale source or architecture refused');
  if (receipt.nativeTree !== policy.nativeTree || nativeSourceTree(repo) !== policy.nativeTree || sha(path.join(repo, 'phone/package-lock.json')) !== policy.lock || sha(path.join(repo, 'phone/scripts/lib/run-shared.mjs')) !== policy.launchHelper) fail('native source, lock or launch helper changed');
  const dirty = git(repo, ['diff', '--name-only', 'HEAD', '--', 'phone']).split('\n').filter(Boolean).filter(nativePath);
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '--', 'phone']).split('\n').filter(Boolean).filter(nativePath).filter(p => !/^phone\/modules\/[^/]+\/android\/(build|\.cxx)\//.test(p));
  if (dirty.length || untracked.length) fail('uncommitted native inputs refused');
  for (const [relative, expected] of Object.entries(policy.nativeProject)) {
    const file = path.join(repo, 'phone/android', relative); regular(file, receipt.root);
    if (sha(file) !== expected) fail('generated native inputs changed');
  }
  const files = { apk: path.join(repo, 'phone/android/app/build/outputs/apk/debug/app-debug.apk'), daemon: path.join(receipt.root, 'rust-target/debug/overseerd'), tui: path.join(receipt.root, 'rust-target/debug/overseer-tui') };
  for (const [kind, file] of Object.entries(files)) {
    regular(file, receipt.root);
    if (receipt[kind] !== policy[kind] || sha(file) !== policy[kind]) fail(`unqualified ${kind} bytes`);
  }
  if (fs.readFileSync(files.tui).subarray(0, 4).toString('hex') !== 'cffaedfe') fail('copy-only TUI must be the retained real Mach-O');
  return Object.freeze({ ...files, receipt: receiptFile, root: receipt.root, architecture: receipt.architecture, apkSha256: policy.apk, daemonSha256: policy.daemon, tuiSha256: policy.tui, nativeTree: policy.nativeTree, sourceHead: receipt.sourceHead, tuiType: 'Mach-O 64-bit little-endian', tuiQualification: 'unqualified copy-only; never executed' });
}
export function qualifiedAndroidArtifact(target, repo, env = process.env) {
  const receipt = env.OVERSEER_ANDROID_PREBUILT_RECEIPT;
  if (!receipt) return null;
  if (!target?.strict) fail('prebuilt reuse requires a complete strict private target');
  const artifact=verifyAndroidArtifact(receipt, repo);
  const sdk=path.dirname(path.dirname(target.adb));
  for(const [relative,expected]of Object.entries(REVIEWED_ANDROID_TOOLS)){const file=path.join(sdk,relative);regular(file,target.root);if(sha(file)!==expected)fail('private SDK tool bytes changed');}
  return artifact;
}
// The runner uses this actual branch; valid reuse never calls native generation
// or Gradle, and a rejected receipt never falls back to those callbacks.
export async function prepareAndroidBuild(artifact, build) { if (!artifact) await build(); }
