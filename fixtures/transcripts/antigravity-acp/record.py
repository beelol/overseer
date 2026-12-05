#!/usr/bin/env python3
"""One batched live recording of `agy acp` (raw, both directions). Each prompt runs once, never retried."""
import json, os, subprocess, sys, threading, time, queue, base64
AGY, WORK, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
env = {k: os.environ[k] for k in ('HOME', 'USER', 'PATH', 'LANG', 'TMPDIR') if k in os.environ}
env['AGY_CLI_DISABLE_AUTO_UPDATE'] = 'true'
if len(sys.argv) > 4 and sys.argv[4] == 'signed-out':
    env['HOME'] = os.path.join(WORK, 'empty-home'); os.makedirs(env['HOME'], exist_ok=True)
log = open(OUT, 'w')
def note(direction, obj):
    log.write(json.dumps({'t': round(time.time() - T0, 3), 'dir': direction, 'msg': obj}) + '\n'); log.flush()
T0 = time.time()
def start():
    p = subprocess.Popen([AGY, 'acp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(OUT + '.stderr', 'a'), text=True, env=env, cwd=WORK)
    q = queue.Queue()
    def rd():
        for line in p.stdout:
            try: m = json.loads(line)
            except Exception: note('raw', line); continue
            note('in', m); q.put(m)
        q.put(None)
    threading.Thread(target=rd, daemon=True).start()
    return p, q
nid = [0]
def send(p, method, params):
    nid[0] += 1; m = {'jsonrpc': '2.0', 'id': nid[0], 'method': method, 'params': params}
    note('out', m); p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush(); return nid[0]
def reply(p, rid, result):
    m = {'jsonrpc': '2.0', 'id': rid, 'result': result}; note('out', m); p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
def notify(p, method, params):
    m = {'jsonrpc': '2.0', 'method': method, 'params': params}; note('out', m); p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
def pick(options, kinds):
    for k in kinds:
        for o in options:
            if o.get('kind') == k: return o['optionId']
    return options[0]['optionId']
def wait(p, q, rid, sid=None, policy=None, limit=300):
    end = time.time() + limit
    while time.time() < end:
        try: m = q.get(timeout=1)
        except queue.Empty: continue
        if m is None: return None
        if m.get('id') == rid and 'method' not in m: return m
        if m.get('method') == 'session/request_permission':
            kind = (m['params'].get('toolCall') or {}).get('kind')
            if policy == 'cancel':
                notify(p, 'session/cancel', {'sessionId': sid}); reply(p, m['id'], {'outcome': {'outcome': 'cancelled'}})
            elif kind == 'execute' and policy != 'allow-all':
                reply(p, m['id'], {'outcome': {'outcome': 'selected', 'optionId': pick(m['params']['options'], ['reject_once'])}})
            else:
                reply(p, m['id'], {'outcome': {'outcome': 'selected', 'optionId': pick(m['params']['options'], ['allow_once'])}})
        elif 'method' in m and 'id' in m:
            m2 = {'jsonrpc': '2.0', 'id': m['id'], 'error': {'code': -32601, 'message': 'not offered'}}; note('out', m2); p.stdin.write(json.dumps(m2) + '\n'); p.stdin.flush()
    note('note', 'timeout waiting for %s' % rid); return None
init = {'protocolVersion': 1, 'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}}
p, q = start()
wait(p, q, send(p, 'initialize', init), limit=30)
r = wait(p, q, send(p, 'session/new', {'cwd': WORK, 'mcpServers': []}), limit=60)
if not r or 'result' not in r or (len(sys.argv) > 4):
    p.terminate(); sys.exit(0)
sid = r['result']['sessionId']
wait(p, q, send(p, 'session/set_config_option', {'sessionId': sid, 'configId': 'thought_level', 'value': 'low'}), limit=30)
png = base64.b64encode(open(os.path.join(WORK, 'picture.png'), 'rb').read()).decode()
def prompt(blocks, policy=None, limit=300):
    return wait(p, q, send(p, 'session/prompt', {'sessionId': sid, 'prompt': blocks}), sid, policy, limit)
prompt([{'type': 'text', 'text': "Do these in order, briefly. 1) Write a three-step plan with your planning or task-list tool. 2) Say in one sentence what the attached image shows. 3) Read README.md. 4) Search this folder for the word hello. 5) Read missing.txt (it does not exist). 6) Append a line 'two' to a.txt. 7) Run the shell command: ls. Then stop."},
        {'type': 'image', 'mimeType': 'image/png', 'data': png}])
prompt([{'type': 'text', 'text': "Start one subagent that lists the files in this folder and reports back. Then view picture.png with your file or image viewing tool and say its main colour in one word."}])
wait(p, q, send(p, 'session/set_mode', {'sessionId': sid, 'modeId': 'accept-edits'}), limit=30)
prompt([{'type': 'text', 'text': "Create b.txt containing the single letter b. Nothing else."}])
wait(p, q, send(p, 'session/set_mode', {'sessionId': sid, 'modeId': 'auto'}), limit=30)
wait(p, q, send(p, 'session/set_mode', {'sessionId': sid, 'modeId': 'default'}), limit=30)
prompt([{'type': 'text', 'text': "Run the shell command: sleep 20 && echo done"}], policy='cancel', limit=120)
prompt([{'type': 'text', 'text': "In one line: what file did I ask you to create?"}])
p.stdin.close(); p.wait(timeout=30)
note('note', 'second process: load')
p, q = start()
wait(p, q, send(p, 'initialize', init), limit=30)
wait(p, q, send(p, 'session/list', {}), limit=30)
wait(p, q, send(p, 'session/load', {'sessionId': sid, 'cwd': WORK, 'mcpServers': []}), limit=60)
time.sleep(3)
p.stdin.close(); p.wait(timeout=30)
note('note', 'end')
