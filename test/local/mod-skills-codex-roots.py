#!/usr/bin/env python3
"""Installed Codex process roots with loopback synthetic Responses turns; no accounts."""
import sys
sys.dont_write_bytecode = True
import importlib.util, json, os, shutil, tempfile, threading, subprocess, hashlib
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import argparse
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--codex', default='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
assert Path(args.codex).is_file(), 'installed Codex required'
repo = Path(__file__).resolve().parents[2]
binary = args.codex

def module(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m
metadata = module('metadata', repo / 'test/local/mod-skills-discovery.py')
responses = module('responses_fixture', repo / 'test/local/codex-mod-isolation.py')
captured = []

class Handler(BaseHTTPRequestHandler):

    def log_message(self, *args):
        pass

    def do_POST(self):
        captured.append(json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0')))))
        raw = responses.text_response('resp_' + str(len(captured)), 'Local fixture complete.')
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    with tempfile.TemporaryDirectory(prefix='overseer-codex-native-catalog-', dir='/private/tmp') as temp:
        root = Path(temp)
        home = root / 'home'
        cfg = home / '.codex'
        cfg.mkdir(parents=True)
        work = root / 'repo'
        work.mkdir()
        first = root / 'first/skills'
        second = root / 'second/skills'
        shutil.copytree(repo / 'fixtures/mods/upstream/tstack/skills', first)
        shutil.copytree(repo / 'fixtures/mods/upstream/tstack/skills', second)
        config = cfg / 'config.toml'
        config.write_text('model_reasoning_effort="low"\n')
        before = config.read_bytes()
        env = {k: os.environ[k] for k in ['PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL'] if k in os.environ}
        env.update(HOME=str(home), CODEX_HOME=str(cfg), XDG_CONFIG_HOME=str(home / 'config'), XDG_DATA_HOME=str(home / 'data'), XDG_CACHE_HOME=str(home / 'cache'), XDG_STATE_HOME=str(home / 'state'))
        provider = '{name="Local fixture",base_url="http://127.0.0.1:' + str(server.server_port) + '/v1",wire_api="responses",requires_openai_auth=false,supports_websockets=false,request_max_retries=0,stream_max_retries=0}'
        observations = []
        saved = None
        seq = 0
        isolated = False
        cleared = False
        reenabled = False
        for name, roots, resume in [('on-new', [first], False), ('off-new', [], False), ('on-resume', [second], True), ('off-resume', [], True)]:
            c = metadata.Metadata([binary, '-c', 'model_provider="fixture"', '-c', 'model_providers.fixture=' + provider, 'app-server'], work, env)

            def rpc(method, params, turn=False):
                global seq
                seq += 1
                i = seq
                value = c.request({'id': i, 'method': method, 'params': params}, lambda r: r.get('id') == i and ('error' in r or not turn) or (turn and r.get('method') == 'turn/completed'))
                return value.get('result', value.get('params'))
            try:
                rpc('initialize', {'clientInfo': {'name': 'overseer-native-catalog', 'version': '1'}, 'capabilities': None})
                c.send({'method': 'initialized'})
                if roots:
                    rpc('skills/extraRoots/set', {'extraRoots': [str(p) for p in roots]})
                catalog = rpc('skills/list', {'cwds': [str(work)], 'forceReload': True})
                selected = [s for group in catalog['data'] for s in group['skills'] if s['name'] in metadata.NAMES]
                assert len(selected) == (9 if roots else 0), (name, selected)
                if name == 'on-new':
                    other = metadata.Metadata([binary, 'app-server'], work, env)
                    try:
                        other.request({'id': 'other-init', 'method': 'initialize', 'params': {'clientInfo': {'name': 'overseer-native-isolation', 'version': '1'}, 'capabilities': None}}, lambda row: row.get('id') == 'other-init')
                        other.send({'method': 'initialized'})
                        data = other.request({'id': 'other-list', 'method': 'skills/list', 'params': {'cwds': [str(work)], 'forceReload': True}}, lambda row: row.get('id') == 'other-list')['result']
                        assert not [skill for group in data['data'] for skill in group['skills'] if skill['name'] in metadata.NAMES]
                        isolated = True
                    finally:
                        other.close()
                    rpc('skills/extraRoots/set', {'extraRoots': []})
                    empty = rpc('skills/list', {'cwds': [str(work)], 'forceReload': True})
                    assert not [skill for group in empty['data'] for skill in group['skills'] if skill['name'] in metadata.NAMES]
                    cleared = True
                    rpc('skills/extraRoots/set', {'extraRoots': [str(first)]})
                    restored = rpc('skills/list', {'cwds': [str(work)], 'forceReload': True})
                    assert len([skill for group in restored['data'] for skill in group['skills'] if skill['name'] in metadata.NAMES]) == 9
                    reenabled = True
                params = {'cwd': str(work), 'approvalPolicy': 'on-request', 'sandbox': 'read-only', 'model': 'mock-model'}
                if resume:
                    params['threadId'] = saved
                result = rpc('thread/resume' if resume else 'thread/start', params)
                tid = result['thread']['id']
                if name == 'on-new':
                    saved = tid
                previous = len(captured)
                done = rpc('turn/start', {'threadId': tid, 'input': [{'type': 'text', 'text': 'Local catalog check ' + name}], 'effort': 'low'}, turn=True)
                assert done['turn']['status'] == 'completed', done
                assert len(captured) == previous + 1, 'each condition must use one loopback response, no retry loop'
                text = json.dumps(captured[-1])
                current = str(roots[0] if roots else first)
                if roots:
                    assert current in text and all(('/' + skill + '/SKILL.md' in text for skill in metadata.NAMES)), (name, 'native skill root mapping/catalog entry did not reach model input')
                if name == 'off-new':
                    assert str(first) not in text and str(second) not in text, 'off must not leak into a fresh thread'
                assert '# Council\\n' not in text, 'skill bodies must remain on demand'
                observations.append({'condition': name, 'catalog_count': len(selected), 'same_saved_thread': tid == saved, 'current_root_in_model_input': current in text, 'request_sha256': hashlib.sha256(text.encode()).hexdigest(), 'model_requests': 1, 'native_turn_status': done['turn']['status']})
            finally:
                c.close()
        assert config.read_bytes() == before
        assert not list(work.iterdir())
        assert not list(cfg.glob('plugins/cache/**/tstack'))
        result = {'version': subprocess.check_output([binary, '--version'], env=env, text=True).strip(), 'observations': observations, 'concurrent_process_isolated': isolated, 'same_process_clear': cleared, 'same_process_reenable': reenabled, 'configuration_unchanged': True, 'project_untouched': True, 'owner_home_used': False, 'paid_model_turns': 0, 'synthetic_loopback_turns': len(captured), 'limits': 'Actual native skill catalog/model-input delivery and saved-thread resume only. Old conversation context may remain after disabling. No model judgment, real provider, helper execution or delegation is inferred.'}
        args.output.write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps(result, indent=2))
finally:
    server.shutdown()
    server.server_close()
    thread.join(timeout=2)
