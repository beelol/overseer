#!/usr/bin/env python3
"""Which Codex app-server channel changes a thread's developer instructions (no paid turns).

Runs the pinned Codex app server against mock-responses.js on localhost, in a throwaway CODEX_HOME:
thread/start with developerInstructions MARK-START, turn 1; a new server process, thread/resume
with developerInstructions MARK-RESUME, turn 2; thread/inject_items with a developer message
MARK-INJECT, turn 3. Writes rpc.jsonl (every request the probe sent, as sent) and
model-requests.json (for each model request: the role of each input message carrying a marker).

usage: probe.py <codex> <empty dir> <port> <out dir>
"""
import json, os, queue, subprocess, sys, threading, time
codex, home, port, out = sys.argv[1:5]
env = dict(os.environ, CODEX_HOME=home, MOCK_KEY='mock')
cfg = ['-c', 'model_provider="mock"', '-c', 'model_providers.mock.name="mock"',
       '-c', f'model_providers.mock.base_url="http://127.0.0.1:{port}/v1"', '-c', 'model_providers.mock.env_key="MOCK_KEY"',
       '-c', 'model_providers.mock.wire_api="responses"', '-c', 'model="gpt-mock"']
sent = []
def server():
    p = subprocess.Popen([codex, *cfg, 'app-server'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, text=True)
    q = queue.Queue(); threading.Thread(target=lambda: [q.put(json.loads(l)) for l in p.stdout], daemon=True).start()
    def send(m): sent.append(m); p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
    def wait(pred):
        end = time.time() + 60
        while time.time() < end:
            try: m = q.get(timeout=1)
            except queue.Empty: continue
            if 'error' in m and 'id' in m: raise SystemExit(f'error: {m}')
            if pred(m): return m
        raise SystemExit('timeout')
    send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'probe', 'version': '0'}}}); wait(lambda m: m.get('id') == 1)
    send({'method': 'initialized'})
    return p, send, wait
cwd = os.path.join(home, 'work'); os.makedirs(cwd, exist_ok=True)
def turn(send, wait, tid, n, text):
    send({'id': 10 + n, 'method': 'turn/start', 'params': {'threadId': tid, 'input': [{'type': 'text', 'text': text, 'text_elements': []}]}})
    wait(lambda m: m.get('method') == 'turn/completed')
p, send, wait = server()
send({'id': 2, 'method': 'thread/start', 'params': {'cwd': cwd, 'approvalPolicy': 'never', 'sandbox': 'read-only', 'developerInstructions': 'MARK-START'}})
tid = wait(lambda m: m.get('id') == 2)['result']['thread']['id']
turn(send, wait, tid, 1, 'MARK-TURN-1')
p.stdin.close(); p.wait(timeout=20)
p, send, wait = server()
send({'id': 3, 'method': 'thread/resume', 'params': {'threadId': tid, 'cwd': cwd, 'approvalPolicy': 'never', 'sandbox': 'read-only', 'developerInstructions': 'MARK-RESUME'}})
wait(lambda m: m.get('id') == 3)
turn(send, wait, tid, 2, 'MARK-TURN-2')
send({'id': 4, 'method': 'thread/inject_items', 'params': {'threadId': tid, 'items': [{'type': 'message', 'role': 'developer', 'content': [{'type': 'input_text', 'text': 'MARK-INJECT'}]}]}})
inject = wait(lambda m: m.get('id') == 4)
turn(send, wait, tid, 3, 'MARK-TURN-3')
p.stdin.close(); p.wait(timeout=20)
version = subprocess.run([codex, '--version'], capture_output=True, text=True).stdout.strip()
with open(os.path.join(out, 'rpc.jsonl'), 'w') as f:
    for m in sent:
        m = json.loads(json.dumps(m).replace(home, '$CODEX_HOME'))
        f.write(json.dumps(m) + '\n')
marks = ['MARK-START', 'MARK-RESUME', 'MARK-INJECT', 'MARK-TURN-1', 'MARK-TURN-2', 'MARK-TURN-3']
rows = []
for line in open(os.path.join(home, 'requests.jsonl')):
    body = json.loads(line)['body']
    if not body or 'input' not in body: continue
    msgs = []
    for item in body['input']:
        if item.get('type') != 'message': continue
        text = ''.join(c.get('text', '') for c in item.get('content', []))
        msgs += [{'role': item['role'], 'marker': k} for k in marks if k in text]
    rows.append({'instructions_has_marker': any(k in (body.get('instructions') or '') for k in marks), 'messages': msgs})
json.dump({'codex': version, 'inject_items_result': inject['result'], 'model_requests': rows}, open(os.path.join(out, 'model-requests.json'), 'w'), indent=2)
print(json.dumps(rows))
