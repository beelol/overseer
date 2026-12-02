#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const target = process.argv[2];
if (!target) throw new Error('target runtime directory required');
if (process.env.MLX_INSTALL_FIXTURE_LOG) {
  fs.appendFileSync(process.env.MLX_INSTALL_FIXTURE_LOG,
    JSON.stringify({ target, version: process.argv[3] || null }) + '\n');
}
fs.mkdirSync(path.join(target, 'bin'), { recursive: true });
if (process.env.MLX_INSTALL_FIXTURE_FAIL === '1') {
  fs.writeFileSync(path.join(target, 'partial'), 'incomplete\n');
  console.error('fixture setup failed');
  process.exit(9);
}
const source = process.env.MLX_INSTALL_FIXTURE_SERVER;
if (!source) throw new Error('MLX_INSTALL_FIXTURE_SERVER required');
const program = path.join(target, 'bin', 'mlx_lm.server');
fs.writeFileSync(program, `#!/bin/sh\nexec ${JSON.stringify(source)} "$@"\n`, { mode: 0o755 });
