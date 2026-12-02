// Signed application updates only. The authoritative daemon/database and editor profile stay put.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const { pipeline, finished } = require('stream/promises');
const { Readable, Transform } = require('stream');
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const canonical = value => JSON.stringify(ordered(value));
const digest = file => new Promise((resolve, reject) => { const hash = crypto.createHash('sha256'); const stream = fs.createReadStream(file); stream.on('data', chunk => hash.update(chunk)); stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex'))); });
const inside = (root, child) => child.startsWith(root + path.sep);
function publicKey(key) { const parsed = key?.type === 'public' ? key : crypto.createPublicKey(key); if (parsed.asymmetricKeyType !== 'ed25519') throw Error('Update keys must use Ed25519.'); return parsed; }
function verify(envelope, key, expected = {}) {
  const value = envelope?.release;
  if (!value || envelope.schema !== 1 || typeof envelope.signature !== 'string' || !crypto.verify(null, Buffer.from(canonical(value)), publicKey(key), Buffer.from(envelope.signature, 'base64'))) throw Error('The update manifest signature is invalid.');
  if (!/^[a-f0-9]{64}$/.test(value.sha256 || '') || !/^[a-f0-9]{40}$/.test(value.overseerCommit || '') || !/^[a-f0-9]{40}$/.test(value.codeOssCommit || '') || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value.version || '')) throw Error('The signed release identity is incomplete.');
  const url = new URL(value.artifactUrl); if (url.protocol !== 'https:' || url.username || url.password) throw Error('Updates require an HTTPS artifact without embedded credentials.');
  for (const field of ['bundleIdentifier', 'platform']) if (expected[field] && value[field] !== expected[field]) throw Error('This update belongs to a different application or platform.');
  if (!Number.isSafeInteger(value.dataMin) || !Number.isSafeInteger(value.dataMax) || value.dataMin > value.dataMax || (expected.dataVersion !== undefined && (expected.dataVersion < value.dataMin || expected.dataVersion > value.dataMax))) throw Error('This release is not compatible with the current daemon data.');
  return value;
}
async function response(url) {
  for (let hop = 0; hop < 5; hop++) {
    const address = new URL(url); if (address.protocol !== 'https:' || address.username || address.password) throw Error('Update redirects must remain HTTPS without credentials.');
    const result = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(120000) });
    if ([301,302,303,307,308].includes(result.status)) { const location = result.headers.get('location'); if (!location) throw Error('The update redirect has no destination.'); url = new URL(location, address).href; continue; }
    if (!result.ok) throw Error(`Update download failed (${result.status}).`);
    return result;
  }
  throw Error('Too many update redirects.');
}
async function fetchManifest(url, key, expected) {
  const result = await response(url); let bytes = 0, chunks = [];
  for await (const chunk of Readable.fromWeb(result.body)) { bytes += chunk.length; if (bytes > 131072) throw Error('The update manifest is too large.'); chunks.push(chunk); }
  const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  verify(envelope, key, expected); return envelope;
}
async function download(envelope, key, destination, expected) {
  const value = verify(envelope, key, expected), temporary = destination + '.partial';
  // Acquire ownership before downloading. EEXIST must never enter cleanup for
  // another attempt's partial artifact. The stream owns and closes this descriptor.
  const output = fs.createWriteStream(temporary, { fd: fs.openSync(temporary, 'wx', 0o600) });
  let bytes = 0;
  const bound = new Transform({ transform(chunk, _, done) { bytes += chunk.length; done(bytes > 2 * 1024 ** 3 ? Error('The update artifact is too large.') : null, chunk); } });
  try {
    const result = await response(value.artifactUrl);
    await pipeline(Readable.fromWeb(result.body), bound, output);
    if (await digest(temporary) !== value.sha256) throw Error('The update artifact checksum does not match its signed manifest.');
    fs.renameSync(temporary, destination); return value;
  } catch (error) {
    output.destroy();
    await finished(output).catch(() => {}); // Wait for our descriptor to close before unlinking.
    fs.rmSync(temporary, { force: true }); throw error;
  }
}
function run(command, args) { return cp.execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'], maxBuffer: 1024 * 1024 }); }
function validateApp(app, release, { assess = true } = {}) {
  const info = path.join(app, 'Contents/Info.plist');
  const id = run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', info]).trim();
  if (id !== release.bundleIdentifier) throw Error('The downloaded application identity does not match its signed release.');
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  if (assess) run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app]);
  const provenance = JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/app/overseer-native/release.json'), 'utf8'));
  for (const field of ['version','overseerCommit','codeOssCommit','dataMin','dataMax']) if (provenance[field] !== release[field]) throw Error('The application provenance does not match the signed release.');
  return true;
}
function unpackVerified(archive, root, release) {
  const folder=fs.mkdtempSync(path.join(root,'standalone-install-'));
  try {
    const entries=run('/usr/bin/unzip',['-Z1',archive]).split('\n').filter(Boolean);
    if(entries.some(name=>path.isAbsolute(name)||name.split('/').includes('..')))throw Error('The verified archive has unsafe paths.');
    run('/usr/bin/ditto',['-x','-k',archive,folder]);
    const apps=fs.readdirSync(folder).filter(name=>name.endsWith('.app'));
    if(apps.length!==1)throw Error('The verified archive must contain exactly one application.');
    const app=path.join(folder,apps[0]);validateApp(app,release);return app;
  } catch(error){fs.rmSync(folder,{recursive:true,force:true});throw error;}
}
async function stage({ envelope, key, root, app, expected }) {
  root = fs.realpathSync(root); app = fs.realpathSync(app);
  if (!inside(root, app) || !app.endsWith('.app')) throw Error('The application must be inside its private standalone root.');
  const value = verify(envelope, key, expected);
  const folder = fs.mkdtempSync(path.join(root, 'standalone-update-'));
  try {
    const archive = path.join(folder, 'artifact.zip'); await download(envelope, key, archive, expected);
    const entries = run('/usr/bin/unzip', ['-Z1', archive]).split('\n').filter(Boolean);
    if (entries.some(name => path.isAbsolute(name) || name.split('/').includes('..'))) throw Error('The update archive has unsafe paths.');
    const tree = path.join(folder, 'unpacked'); fs.mkdirSync(tree);
    run('/usr/bin/ditto', ['-x','-k',archive,tree]);
    const apps = fs.readdirSync(tree).filter(name => name.endsWith('.app'));
    if (apps.length !== 1) throw Error('The update must contain exactly one application.');
    const staged = path.join(tree, apps[0]); validateApp(staged, value);
    const plan = { schema:1, app, staged, root, release:value, previous:path.join(root,'previous.app'), status:'staged' };
    fs.writeFileSync(path.join(folder,'plan.json'), JSON.stringify(plan,null,2)+'\n',{mode:0o600});
    return { ...plan, archive, planFile:path.join(folder,'plan.json') };
  } catch (error) { fs.rmSync(folder,{recursive:true,force:true}); throw error; }
}
function installPaths(plan) {
  const root = fs.realpathSync(plan.root), app = path.resolve(plan.app), staged = path.resolve(plan.staged);
  const previous = path.join(root, 'previous.app');
  // Re-read actual filesystem identities at install time. A saved plan is not authority
  // to delete an arbitrary backup or follow a replaced staging symlink.
  if (path.resolve(plan.root) !== root || path.dirname(app) !== root || !app.endsWith('.app') ||
      app === previous || path.resolve(plan.previous) !== previous ||
      !inside(root, staged) || !staged.endsWith('.app') || staged === app || staged === previous ||
      inside(app, staged) || inside(previous, staged) ||
      fs.realpathSync(app) !== app || fs.realpathSync(staged) !== staged ||
      !fs.statSync(app).isDirectory() || !fs.statSync(staged).isDirectory() ||
      (fs.existsSync(previous) && (fs.realpathSync(previous) !== previous || !fs.statSync(previous).isDirectory()))) {
    throw Error('The update application, staging and dedicated backup must stay inside their private standalone root.');
  }
  return { root, app, staged, previous };
}
async function install(plan, { socket, leaseModule, launch, isRunning, validate = validateApp, exchange, checkpoint }) {
  plan = { ...plan, ...installPaths(plan) };
  // Replacement and interrupted backup finalization both require the real idle lease.
  const lease = await require(leaseModule).prepare(socket,{required:true});
  const atomic = require('./atomic-update.cjs');
  try {
    atomic.recover(plan.root);
    installPaths(plan);
    validate(plan.staged, plan.release);
    const schema=lease.hello?.data_schema_version;
    if(!Number.isSafeInteger(schema)||schema<plan.release.dataMin||schema>plan.release.dataMax)throw Error('The live daemon data version is unknown or incompatible. Current application retained.');
    if (await isRunning(plan.app)) return { status:'deferred', reason:'Close Overseer to install its prepared update. Existing windows and buffers stay open.' };
    installPaths(plan); // Lease/running checks awaited: refuse paths changed while waiting.
    const before=atomic.identity(plan.app), replacement=atomic.identity(plan.staged);
    try {
      atomic.swap({root:plan.root,app:plan.app,incoming:plan.staged,backup:plan.previous,kind:'install'},{exchange,checkpoint,leaseFd:lease.childFd});
      await launch(plan.app);
      fs.writeFileSync(path.join(plan.root,'installed-release.json'),JSON.stringify(plan.release,null,2)+'\n');
      return {status:'updated',version:plan.release.version};
    } catch (error) {
      if(await isRunning(plan.app))return {status:'needs_attention',reason:'The replacement is still running without a readiness receipt. Its previous build is retained; close it before retrying or rolling back.'};
      atomic.recover(plan.root);
      if(atomic.identity(plan.app)!==replacement)throw Error(`The update could not be published. Current application retained: ${error.message}`);
      if(atomic.identity(plan.previous)!==before)throw Error('The previous application changed. Both remaining builds were retained.');
      atomic.swap({root:plan.root,app:plan.app,incoming:plan.previous,backup:path.join(plan.root,'failed-update.app'),kind:'restore'},{exchange,checkpoint,leaseFd:lease.childFd});
      try { await launch(plan.app); } catch {}
      throw Error(`The update did not launch. The previous application was restored: ${error.message}`);
    }
  } finally { try { await lease.cancel(); } finally { lease.close(); } }
}
function rollbackPaths(root,app){
  const previous=path.join(root,'previous.app'),failed=path.join(root,'failed-update.app');
  if(path.dirname(app)!==root||!app.endsWith('.app')||app===previous||app===failed||fs.realpathSync(app)!==app||!fs.statSync(app).isDirectory())throw Error('Rollback requires the canonical application in its private root.');
  for(const file of [previous,failed])if(fs.existsSync(file)&&(fs.realpathSync(file)!==file||!fs.lstatSync(file).isDirectory()))throw Error('Rollback backup paths cannot be aliases or non-directories.');
  return{previous,failed};
}
async function rollback({ root, app, socket, leaseModule, launch, isRunning, validate = validateApp, exchange, checkpoint }) {
  root=fs.realpathSync(root);app=path.resolve(app);rollbackPaths(root,app);
  const atomic=require('./atomic-update.cjs'),lease=await require(leaseModule).prepare(socket,{required:true});
  try {
    atomic.recover(root);
    const {previous,failed}=rollbackPaths(root,app);
    if(!fs.existsSync(previous))throw Error('There is no previous standalone application to restore.');
    const release=JSON.parse(fs.readFileSync(path.join(previous,'Contents/Resources/app/overseer-native/release.json'),'utf8'));
    validate(previous,release);
    const schema=lease.hello?.data_schema_version;
    if(!Number.isSafeInteger(schema)||schema<release.dataMin||schema>release.dataMax)throw Error('The previous application cannot read the current live daemon data. Rollback was refused.');
    if(await isRunning(app))return {status:'deferred',reason:'Close Overseer before rolling back. Your profile and daemon state stay in place.'};
    rollbackPaths(root,app);
    const before=atomic.identity(app),replacement=atomic.identity(previous);
    try {
      atomic.swap({root,app,incoming:previous,backup:failed,kind:'rollback'},{exchange,checkpoint,leaseFd:lease.childFd});
      await launch(app);return {status:'rolled_back',version:release.version};
    }catch(error){
      if(await isRunning(app))return {status:'needs_attention',reason:'The rollback app is still running. Both application builds remain available.'};
      atomic.recover(root);
      if(atomic.identity(app)===replacement){
        if(atomic.identity(failed)!==before)throw Error('The retained application changed. Both builds were retained.');
        atomic.swap({root,app,incoming:failed,backup:previous,kind:'undo-rollback'},{exchange,checkpoint,leaseFd:lease.childFd});
      }
      throw error;
    }
  }finally{try{await lease.cancel();}finally{lease.close();}}
}
module.exports={canonical,verify,digest,fetchManifest,download,validateApp,unpackVerified,stage,install,rollback};
