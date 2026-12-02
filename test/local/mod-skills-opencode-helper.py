#!/usr/bin/env python3
"""Installed OpenCode: on-demand pinned skill + helper ask/reject/once, local mock only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time

import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--opencode', default=shutil.which('opencode') or str(Path.home() / '.opencode/bin/opencode'))
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
assert Path(args.opencode).is_file(), 'installed OpenCode required'
repo = Path(__file__).resolve().parents[2]
# The synthetic upstream skills stand-in (fixtures/mods/upstream/tstack).
skills_root = repo / 'fixtures/mods/upstream/tstack'
names = sorted(p.parent.name for p in (skills_root / 'skills').glob('*/SKILL.md'))
relative_helper = 'skills/babysit-pr/scripts/pr-wait'
helper_pin = hashlib.sha256((skills_root / relative_helper).read_bytes()).hexdigest()

def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]

def bounded_wait(read, condition, seconds, description):
    deadline = time.monotonic() + seconds
    while True:
        value = read()
        if condition(value):
            return value
        assert time.monotonic() < deadline, description + ': ' + repr(value)[:2000]
        time.sleep(.05)

def completion(tool, arguments=None):
    message = {'role': 'assistant', 'content': None if tool else 'Local fixture complete.'}
    if tool:
        message['tool_calls'] = [{'id': 'call_' + tool, 'type': 'function', 'function': {'name': tool, 'arguments': json.dumps(arguments)}}]
    return {'id': 'chatcmpl_fixture', 'object': 'chat.completion', 'created': 1, 'model': 'mock-coder', 'choices': [{'index': 0, 'message': message, 'finish_reason': 'tool_calls' if tool else 'stop'}], 'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2}}

def text_values(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from text_values(item)
    elif isinstance(value, list):
        for item in value:
            yield from text_values(item)

results = []
with tempfile.TemporaryDirectory(prefix='overseer-opencode-helper-', dir='/private/tmp') as temporary:
    root = Path(temporary)
    for decision in ['reject', 'once']:
        case = root / decision
        home, work = case / 'home', case / 'repo'
        home.mkdir(parents=True)
        work.mkdir()
        skills = work / 'private-skills'
        shutil.copytree(repo / 'fixtures/mods/upstream/tstack/skills', skills)
        helper = skills / 'babysit-pr/scripts/pr-wait'
        helper.chmod(0o500)
        witness = work / 'helper-ran'
        command = shlex.quote(str(helper)) + ' --help && printf qualified-once >> ' + shlex.quote(str(witness))
        captured, errors = [], []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *ignored):
                pass

            def do_POST(self):
                try:
                    assert self.path == '/v1/chat/completions', self.path
                    length = int(self.headers.get('Content-Length', '0'))
                    assert 0 < length < 8 * 1024 * 1024
                    body = json.loads(self.rfile.read(length))
                    captured.append(body)
                    phase = len(captured)
                    assert phase <= (4 if decision == 'once' else 3), 'unexpected extra model request'
                    if phase == 1:
                        assert any(tool.get('function', {}).get('name') == 'skill' for tool in body.get('tools', [])), 'native skill tool missing'
                        response = completion('skill', {'name': 'babysit-pr'})
                    elif phase in [2, 4]:
                        response = completion('bash', {'command': command, 'description': 'Print pinned helper usage only'})
                    else:
                        response = completion(None)
                    if body.get('stream'):
                        message = response['choices'][0]['message']
                        delta = dict(message)
                        if 'tool_calls' in delta:
                            delta['tool_calls'][0]['index'] = 0
                        chunk = {**response, 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': delta, 'finish_reason': None}]}
                        end = {**response, 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': {}, 'finish_reason': response['choices'][0]['finish_reason']}]}
                        raw = ('data: ' + json.dumps(chunk) + '\n\ndata: ' + json.dumps(end) + '\n\ndata: [DONE]\n\n').encode()
                        mime = 'text/event-stream'
                    else:
                        raw, mime = json.dumps(response).encode(), 'application/json'
                    self.send_response(200)
                    self.send_header('Content-Type', mime)
                    self.send_header('Content-Length', str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except Exception as error:
                    errors.append(repr(error))
                    self.send_error(500, 'isolated fixture contract failed')

        mock = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        mock.daemon_threads = True
        thread = threading.Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        env = {key: os.environ[key] for key in ['PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL'] if key in os.environ}
        env.update(HOME=str(home), XDG_CONFIG_HOME=str(home / 'config'), XDG_CACHE_HOME=str(home / 'cache'), XDG_DATA_HOME=str(home / 'data'), XDG_STATE_HOME=str(home / 'state'), OPENCODE_DISABLE_AUTOUPDATE='1', OPENCODE_DISABLE_MODELS_FETCH='1')
        config = {'enabled_providers': ['mock'], 'model': 'mock/mock-coder', 'small_model': 'mock/mock-coder', 'provider': {'mock': {'npm': '@ai-sdk/openai-compatible', 'options': {'baseURL': f'http://127.0.0.1:{mock.server_port}/v1', 'apiKey': 'fixture'}, 'models': {'mock-coder': {'name': 'Local synthetic helper fixture', 'limit': {'context': 32000, 'output': 1024}}}}}, 'permission': {'*': 'deny', 'skill': 'ask', 'bash': 'ask'}, 'skills': {'paths': [str(skills)], 'urls': []}}
        env['OPENCODE_CONFIG_CONTENT'] = json.dumps(config)
        port = free_port()
        log_path = case / 'server.log'
        log = log_path.open('w')
        process = subprocess.Popen([args.opencode, 'serve', '--print-logs', '--pure', '--hostname', '127.0.0.1', '--port', str(port)], cwd=work, env=env, stdout=log, stderr=log, start_new_session=True)

        def api(path, body=None):
            query = '?directory=' + urllib.parse.quote(str(work), safe='')
            request = urllib.request.Request(f'http://127.0.0.1:{port}' + path + query, data=None if body is None else json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(request, timeout=5) as response:
                raw = response.read()
                return json.loads(raw) if raw else None

        def permissions():
            assert not errors, errors
            return api('/permission')

        try:
            deadline = time.monotonic() + 20
            while True:
                try:
                    catalog = api('/skill')
                    break
                except (urllib.error.URLError, TimeoutError):
                    assert process.poll() is None and time.monotonic() < deadline, 'native server startup failed'
                    time.sleep(.1)
            assert sorted(row['name'] for row in catalog if row['name'] in names) == names
            session = api('/session', {'title': 'Private pinned helper ' + decision})['id']
            api('/session/' + session + '/prompt_async', {'parts': [{'type': 'text', 'text': 'Load babysit-pr on demand and print its pinned helper usage through normal permissions. No PR monitoring.'}]})
            permission = bounded_wait(permissions, lambda rows: any(row['sessionID'] == session and row['permission'] == 'skill' for row in rows), 20, 'skill permission not presented')
            skill_request = next(row for row in permission if row['sessionID'] == session and row['permission'] == 'skill')
            assert not witness.exists()
            api('/permission/' + skill_request['id'] + '/reply', {'reply': 'once'})
            permission = bounded_wait(permissions, lambda rows: any(row['sessionID'] == session and row['permission'] == 'bash' for row in rows), 20, 'helper permission not presented')
            bash_request = next(row for row in permission if row['sessionID'] == session and row['permission'] == 'bash')
            assert not witness.exists(), 'helper ran before native permission'
            api('/permission/' + bash_request['id'] + '/reply', {'reply': decision})
            bounded_wait(lambda: api('/session/status'), lambda status: session not in status or status[session].get('type') == 'idle', 20, 'native turn did not finish')
            assert not errors, errors
            allowed = decision == 'once'
            if not allowed:
                # Installed OpenCode stops the turn on rejection without another
                # provider request. Explicit native resume must retain that error.
                assert len(captured) == 2, len(captured)
                api('/session/' + session + '/prompt_async', {'parts': [{'type': 'text', 'text': 'Report the denied result only. Do not execute another tool.'}]})
                bounded_wait(lambda: len(captured), lambda count: count == 3, 20, 'denied context did not reach explicit native resume')
                bounded_wait(lambda: api('/session/status'), lambda status: session not in status or status[session].get('type') == 'idle', 20, 'native resume did not finish')
                tool_results = [message for message in captured[2]['messages'] if message.get('role') == 'tool']
                assert any(any(word in json.dumps(message).lower() for word in ['reject', 'denied']) for message in tool_results), tool_results
            assert len(captured) == 3, len(captured)
            messages = api('/session/' + session + '/message')
            bash = [part for message in messages for part in message.get('parts', []) if part.get('type') == 'tool' and part.get('tool') == 'bash']
            assert len(bash) == 1, bash
            assert bash[0]['state']['status'] == ('completed' if allowed else 'error'), bash
            assert witness.exists() == allowed, 'native deny/allow did not control execution'
            if allowed:
                assert witness.read_text() == 'qualified-once'
                assert 'usage: pr-wait' in json.dumps(captured[2]).lower()
            assert all(name in json.dumps(captured[0]) for name in names), 'native model input omitted catalog entries'
            assert 'pr-wait' in json.dumps(captured[1]) and 'babysit-pr' in json.dumps(captured[1]), 'on-demand skill/support path absent from provider input'
            body = (skills / 'babysit-pr/SKILL.md').read_text().split('---', 2)[2].strip()
            tool_messages = [message for message in captured[1]['messages'] if message.get('role') == 'tool']
            assert any(body in value for value in text_values(tool_messages)), 'native on-demand tool omitted or changed the pinned skill body'
            assert hashlib.sha256(helper.read_bytes()).hexdigest() == helper_pin
            once_did_not_persist = None
            if allowed:
                api('/session/' + session + '/prompt_async', {'parts': [{'type': 'text', 'text': 'Request that same helper command once more through normal permissions.'}]})
                permissions_again = bounded_wait(permissions, lambda rows: any(row['sessionID'] == session and row['permission'] == 'bash' for row in rows), 20, 'Allow once leaked into a later helper invocation')
                second_request = next(row for row in permissions_again if row['sessionID'] == session and row['permission'] == 'bash')
                assert second_request['id'] != bash_request['id']
                assert witness.read_text() == 'qualified-once', 'second helper ran before fresh approval'
                api('/permission/' + second_request['id'] + '/reply', {'reply': 'reject'})
                bounded_wait(lambda: api('/session/status'), lambda status: session not in status or status[session].get('type') == 'idle', 20, 'second rejected invocation did not finish')
                assert len(captured) == 4, len(captured)
                assert witness.read_text() == 'qualified-once', 'rejected second helper executed'
                second_messages = api('/session/' + session + '/message')
                tool_parts = [part for message in second_messages for part in message.get('parts', []) if part.get('type') == 'tool' and part.get('tool') == 'bash']
                assert len(tool_parts) == 2 and tool_parts[-1]['state']['status'] == 'error', tool_parts
                once_did_not_persist = True
            results.append({'permission_reply': decision, 'skill_permission_presented': True, 'helper_permission_presented_before_execution': True, 'tool_status': bash[0]['state']['status'], 'helper_executed_once': allowed, 'provider_requests': len(captured), 'allow_once_does_not_authorize_later_invocation': once_did_not_persist, 'denial_stops_without_automatic_provider_retry': not allowed, 'denied_tool_context_in_explicit_resume': not allowed, 'all_nine_names_in_native_provider_input': True, 'on_demand_skill_and_helper_path_in_provider_input': True, 'pinned_skill_body_in_native_tool_result': True, 'helper_sha256_unchanged': helper_pin, 'permission_scopes': {'skill': skill_request['patterns'], 'bash': bash_request['patterns']}})
        except Exception:
            args.output.with_suffix('.failure.json').write_text(json.dumps({'decision': decision, 'errors': errors, 'provider_request_count': len(captured), 'native_log_tail': log_path.read_text(errors='replace')[-12000:]}, indent=2) + '\n')
            raise
        finally:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            log.close()
            mock.shutdown()
            mock.server_close()
            thread.join(timeout=2)
    result = {'version': subprocess.check_output([args.opencode, '--version'], env=env, text=True).strip(), 'binary_sha256': hashlib.sha256(Path(args.opencode).resolve().read_bytes()).hexdigest(), 'observations': results, 'owner_home_used': False, 'paid_provider_requests': 0, 'enabled_providers': ['mock (loopback only)'], 'qualification': 'Actual installed native on-demand skill loading and helper --help permission reject/once, including provider-visible tool outcomes. No PR monitoring, GitHub action, other helper, model judgment or complete Mod experiment is inferred.'}
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))
