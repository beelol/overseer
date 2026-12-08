#!/usr/bin/env python3
"""Record the pinned Codex app server's `model/list` (no login, no model turn).

Starts `<codex> app-server` in an empty CODEX_HOME with no OPENAI_*/CODEX_* variables, sends
`initialize`, `initialized` and `model/list`, and writes the result as the fixture's JSON
(one-space indent, no trailing newline).

usage: python3 -I record.py <codex> <empty dir> <out.json>
"""
import json, os, queue, subprocess, sys, threading, time
codex, home, out = sys.argv[1:4]
env = {k: v for k, v in os.environ.items() if not k.startswith(('OPENAI', 'CODEX'))}
env['CODEX_HOME'] = home
p = subprocess.Popen([codex, 'app-server'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, text=True)
q = queue.Queue(); threading.Thread(target=lambda: [q.put(json.loads(l)) for l in p.stdout], daemon=True).start()
def send(m): p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
def wait(i):
    end = time.time() + 60
    while time.time() < end:
        try: m = q.get(timeout=1)
        except queue.Empty: continue
        if m.get('id') == i:
            if 'error' in m: raise SystemExit(f'error: {m}')
            return m
    raise SystemExit('timeout')
send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'probe', 'version': '0'}}}); wait(1)
send({'method': 'initialized'})
send({'id': 2, 'method': 'model/list', 'params': {}}); result = wait(2)['result']
p.stdin.close(); p.wait(timeout=20)
with open(out, 'w') as f: f.write(json.dumps(result, indent=1, ensure_ascii=False))
