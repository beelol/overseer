import json, os, queue, subprocess, sys, threading, time
codex, home, port = sys.argv[1:4]
env = dict(os.environ, CODEX_HOME=home, MOCK_KEY='mock')
cfg = ['-c', 'model_provider="mock"', '-c', 'model_providers.mock.name="mock"',
       '-c', f'model_providers.mock.base_url="http://127.0.0.1:{port}/v1"', '-c', 'model_providers.mock.env_key="MOCK_KEY"',
       '-c', 'model_providers.mock.wire_api="responses"', '-c', 'model="gpt-mock"']
p = subprocess.Popen([codex, *cfg, 'app-server'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, text=True)
q = queue.Queue(); threading.Thread(target=lambda: [q.put(json.loads(l)) for l in p.stdout], daemon=True).start()
def send(m): p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
seen = []
def wait(pred, t=60):
    end = time.time() + t
    while time.time() < end:
        try: m = q.get(timeout=1)
        except queue.Empty: continue
        seen.append(m)
        if 'error' in m and 'id' in m: raise SystemExit(f'error: {m}')
        if pred(m): return m
    raise SystemExit('timeout')
send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'probe', 'version': '0'}}}); wait(lambda m: m.get('id') == 1)
send({'method': 'initialized'})
cwd = os.path.join(home, 'work'); os.makedirs(cwd, exist_ok=True)
send({'id': 2, 'method': 'thread/start', 'params': {'cwd': cwd, 'approvalPolicy': 'never', 'sandbox': 'read-only'}})
tid = wait(lambda m: m.get('id') == 2)['result']['thread']['id']
send({'id': 3, 'method': 'turn/start', 'params': {'threadId': tid, 'input': [{'type': 'text', 'text': 'go', 'text_elements': []}]}})
wait(lambda m: m.get('method') == 'turn/completed')
p.kill()
for m in seen:
    if m.get('method') == 'item/completed' and m['params']['item'].get('type') == 'commandExecution':
        it = m['params']['item']
        print(json.dumps({k: it.get(k) for k in ['command', 'cwd', 'status', 'exitCode', 'commandActions']}))
