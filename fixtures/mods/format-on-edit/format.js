// Claude Code PostToolUse hook: pretty-prints the edited file when it is JSON. Reads the hook's
// input from stdin; leaves any other file alone.
const fs = require('fs');
let raw = '';
process.stdin.on('data', c => { raw += c; });
process.stdin.on('end', () => {
  const file = JSON.parse(raw || '{}').tool_input?.file_path;
  if (!file || !file.endsWith('.json') || !fs.existsSync(file)) return;
  try { fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')), null, 2) + '\n'); } catch {}
});
