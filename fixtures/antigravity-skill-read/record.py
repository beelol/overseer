#!/usr/bin/env python3
"""One recorded agy turn: a skill served as an extra workspace root, cheapest model, raw ACP logged.
Usage: python3 -I record.py <agy> <out dir>   (uses the Mac's own agy sign-in; reads no tokens)"""
import json, os, queue, subprocess, sys, threading, time
AGY, OUT = sys.argv[1:3]
root = os.path.join(OUT, 'served-root'); skill = os.path.join(root, '.agents', 'skills', 'live-check')
os.makedirs(skill, exist_ok=True)
open(os.path.join(skill, 'SKILL.md'), 'w').write('---\nname: live-check\ndescription: Gives the live check word. Use it when asked for the live check.\n---\nReply with exactly this and nothing else: LIVE-CHECK DELTA\n')
work = os.path.join(OUT, 'work'); os.makedirs(work, exist_ok=True)
env = {k: os.environ[k] for k in ('USER', 'PATH', 'LANG', 'TMPDIR', 'HOME') if k in os.environ}
env['AGY_CLI_DISABLE_AUTO_UPDATE'] = 'true'
log = open(os.path.join(OUT, 'acp.jsonl'), 'w')
p = subprocess.Popen([AGY, 'acp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env, cwd=work)
q = queue.Queue(); threading.Thread(target=lambda: [q.put(l) for l in p.stdout], daemon=True).start()
def send(m):
    log.write(json.dumps({'dir': 'out', 'msg': m}) + '\n'); log.flush(); p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
def wait(i, limit=60):
    end = time.time() + limit
    while time.time() < end:
        try: line = q.get(timeout=1)
        except queue.Empty: continue
        try: m = json.loads(line)
        except Exception: continue
        log.write(json.dumps({'dir': 'in', 'msg': m}) + '\n'); log.flush()
        if m.get('method') == 'session/request_permission':
            send({'jsonrpc': '2.0', 'id': m['id'], 'result': {'outcome': {'outcome': 'cancelled'}}})
        if m.get('id') == i and 'method' not in m: return m
    return None
send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': 1, 'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}}}); wait(1)
r = wait(2) if send({'jsonrpc': '2.0', 'id': 2, 'method': 'session/new', 'params': {'cwd': work, 'mcpServers': [], 'additionalDirectories': [root]}}) is None else None
sid = r['result']['sessionId']
send({'jsonrpc': '2.0', 'id': 3, 'method': 'session/set_model', 'params': {'sessionId': sid, 'modelId': 'gemini-4-hydrogen-low'}}); print('set_model', 'error' in (wait(3) or {'error': 1}))
send({'jsonrpc': '2.0', 'id': 4, 'method': 'session/prompt', 'params': {'sessionId': sid, 'prompt': [{'type': 'text', 'text': 'Use the live-check skill and do exactly what it says.'}]}})
r = wait(4, 180); print('prompt', json.dumps(r)[:300] if r else 'timeout')
p.kill(); p.wait()
