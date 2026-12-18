'use strict';
// node extension/scripts/genui-schema.js [--check]
// Compiles extension/media/genui.schema.json, the JSON Schema every Overseer view is checked against,
// into extension/media/vendor/genui-validate.js with ajv's standalone code (ajv 8, locked in
// extension/tooling/vsce). The webviews' Content-Security-Policy runs no eval, which ajv's own
// compile needs, so the validator is compiled here once; the webview loads the result as a plain
// script (`window.OverseerGenUIValidate`), and Node tests `require` it. ajv's one runtime helper the
// code uses (`ucs2length`, string length in code points) is inlined from ajv's own file.
// --check: exit 1 when the committed file differs from what this writes (test/unit/genui.js).
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const tooling = path.join(root, 'tooling/vsce/node_modules');
const out = path.join(root, 'media/vendor/genui-validate.js');

function build() {
  if (!fs.existsSync(path.join(tooling, 'ajv'))) throw new Error('ajv is missing: run `npm ci --ignore-scripts --prefix extension/tooling/vsce`');
  const Ajv = require(path.join(tooling, 'ajv'));
  const standalone = require(path.join(tooling, 'ajv/dist/standalone')).default;
  const version = require(path.join(tooling, 'ajv/package.json')).version;
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'media/genui.schema.json'), 'utf8'));
  const ajv = new Ajv({ discriminator: true, allErrors: true, strict: true, code: { source: true, lines: true } });
  const code = standalone(ajv, ajv.compile(schema));
  const helpers = {};
  for (const name of new Set(code.match(/require\("ajv\/dist\/runtime\/[a-z0-9]+"\)/gi) || [])) {
    const id = name.slice(9, -2);
    helpers[id] = fs.readFileSync(path.join(tooling, id + '.js'), 'utf8').replace(/\/\/# sourceMappingURL=.*$/m, '').trim();
  }
  const runtime = Object.entries(helpers).map(([id, source]) =>
    `  ${JSON.stringify(id)}: (function () { const exports = {}; ${source.split('\n').join('\n    ')}\n    return exports; })(),`).join('\n');
  return `// GENERATED from extension/media/genui.schema.json by extension/scripts/genui-schema.js with ajv
// ${version}'s standalone code (MIT, Copyright (c) 2015-2021 Evgeny Poberezkin; licences/ajv-LICENSE).
// Do not edit: run \`node extension/scripts/genui-schema.js\` after changing the schema.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerGenUIValidate = factory();
})(typeof self !== 'undefined' ? self : this, function () {
const runtime = {
${runtime}
};
const require = id => runtime[id];
const module = { exports: {} };
let exports = module.exports;
${code.trim()}
return module.exports;
});
`;
}

if (require.main === module) {
  const text = build();
  if (process.argv.includes('--check')) {
    const same = fs.existsSync(out) && fs.readFileSync(out, 'utf8') === text;
    console.log(same ? 'genui-validate.js matches the schema' : 'genui-validate.js differs from the schema: run node extension/scripts/genui-schema.js');
    process.exit(same ? 0 : 1);
  }
  fs.writeFileSync(out, text);
  console.log(`wrote ${path.relative(path.resolve(root, '..'), out)}`);
}
module.exports = { build };
