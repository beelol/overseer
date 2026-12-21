#!/usr/bin/env python3
"""Record what the pinned Codex app server sends for a gateway spend limit (no login, no model turn).

A localhost mock Responses API answers HTTP 429 with the body Codex reads as a gateway spend limit
(codex-api/src/api_bridge.rs: type usage_limit_reached, code spend_limit_reached, empty message, so
Codex uses its own text). The app server runs in an empty CODEX_HOME with no OPENAI_*/CODEX_*
variables; one turn starts. Prints the `error` and `turn/completed` notifications exactly as sent.

usage: python3 -I record-codex-gateway-limit.py <codex> <empty dir>
"""
import http.server, json, os, queue, subprocess, sys, threading, time
codex, home = sys.argv[1:3]
BODY = json.dumps({'error': {'type': 'usage_limit_reached', 'code': 'spend_limit_reached', 'message': ''}}).encode()

class Mock(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length') or 0))
        self.send_response(429); self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(BODY))); self.end_headers(); self.wfile.write(BODY)
    def log_message(self, *a): pass

mock = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Mock)
threading.Thread(target=mock.serve_forever, daemon=True).start()
env = {k: v for k, v in os.environ.items() if not k.startswith(('OPENAI', 'CODEX'))}
env.update(CODEX_HOME=home, MOCK_KEY='mock')
cfg = ['-c', 'model_provider="mock"', '-c', 'model_providers.mock.name="mock"',
       '-c', f'model_providers.mock.base_url="http://127.0.0.1:{mock.server_port}/v1"', '-c', 'model_providers.mock.env_key="MOCK_KEY"',
       '-c', 'model_providers.mock.wire_api="responses"', '-c', 'model="gpt-mock"']
p = subprocess.Popen([codex, *cfg, 'app-server'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, text=True)
q = queue.Queue(); threading.Thread(target=lambda: [q.put(l) for l in p.stdout], daemon=True).start()
def send(m): p.stdin.write(json.dumps(m) + '\n'); p.stdin.flush()
def wait(pred):
    end = time.time() + 60
    while time.time() < end:
        try: line = q.get(timeout=1)
        except queue.Empty: continue
        m = json.loads(line)
        if m.get('method') in ('error', 'turn/completed'): sys.stdout.write(line)
        if pred(m): return m
    raise SystemExit('timeout')
send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'probe', 'version': '0'}}}); wait(lambda m: m.get('id') == 1)
send({'method': 'initialized'})
cwd = os.path.join(home, 'work'); os.makedirs(cwd, exist_ok=True)
send({'id': 2, 'method': 'thread/start', 'params': {'cwd': cwd, 'approvalPolicy': 'never', 'sandbox': 'read-only'}})
tid = wait(lambda m: m.get('id') == 2)['result']['thread']['id']
send({'id': 3, 'method': 'turn/start', 'params': {'threadId': tid, 'input': [{'type': 'text', 'text': 'hi', 'text_elements': []}]}})
wait(lambda m: m.get('method') == 'turn/completed')
p.stdin.close(); p.wait(timeout=20); mock.shutdown()
