// Keep the recorded developer-instruction requests tied to the installed Codex protocol.
// The optional binary comparison uses no model turns, credentials or network requests.
'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Ajv = require('../../extension/tooling/vsce/node_modules/ajv');
const version = require('../../daemon/harness-pins.json').tools.codex.version;
const fixtures = path.join(__dirname, '../../fixtures/codex-instructions');
const schemaDir = path.join(fixtures, 'schema-' + version);
const methods = new Map([
  ['thread/start', 'ThreadStartParams.json'],
  ['thread/resume', 'ThreadResumeParams.json'],
  ['thread/inject_items', 'ThreadInjectItemsParams.json'],
  ['turn/start', 'TurnStartParams.json'],
]);

function checkRecording() {
  const ajv = new Ajv({ strict: false, validateFormats: false });
  const validators = new Map();
  for (const [method, file] of methods) {
    const schema = JSON.parse(fs.readFileSync(path.join(schemaDir, file), 'utf8'));
    validators.set(method, ajv.compile(schema));
  }
  const seen = new Set();
  const lines = fs.readFileSync(path.join(fixtures, 'rpc.jsonl'), 'utf8').trim().split('\n');
  for (const line of lines) {
    const { method, params } = JSON.parse(line);
    if (method === 'initialize' || method === 'initialized') continue;
    const validate = validators.get(method);
    assert(validate, 'Missing pinned schema for ' + method);
    assert(validate(params), method + ' violates the pinned schema: ' + ajv.errorsText(validate.errors));
    seen.add(method);
  }
  assert.deepEqual(seen, new Set(methods.keys()));
  assert(!validators.get('turn/start')({ threadId: 'example', input: 'not an array' }));
}

function compareBinary(binary) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-schema-'));
  const out = path.join(home, 'generated');
  const env = { HOME: home, CODEX_HOME: home, PATH: process.env.PATH };
  try {
    const run = args => cp.execFileSync(binary, args, { cwd: home, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(run(['--version']).trim(), 'codex-cli ' + version);
    run(['app-server', 'generate-json-schema', '--out', out]);
    for (const file of methods.values()) {
      const generated = fs.readFileSync(path.join(out, 'v2', file));
      assert(generated.equals(fs.readFileSync(path.join(schemaDir, file))), file + ' differs from pinned Codex');
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

checkRecording();
if (process.argv[2]) compareBinary(path.resolve(process.argv[2]));
console.log('Codex ' + version + ': checked ' + methods.size + ' recorded request types' + (process.argv[2] ? ' and generated schemas' : ''));
