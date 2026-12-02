#!/usr/bin/env python3
"""Actual installed Claude tool approvals; pinned helper --help only, loopback mock model."""
import sys
sys.dont_write_bytecode = True
import importlib.util, json, os, shutil, subprocess, tempfile, threading, shlex
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import argparse
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--claude', default=shutil.which('claude'))
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
assert args.claude and Path(args.claude).is_file(), 'installed Claude required'
repo = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('discovery', repo / 'test/local/mod-skills-discovery.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def stream(block, reason):
    initial = dict(block)
    if block['type'] == 'tool_use':
        initial['input'] = {}
    else:
        initial['text'] = ''
    events = [('message_start', {'type': 'message_start', 'message': {'id': 'msg_helper_fixture', 'type': 'message', 'role': 'assistant', 'model': 'haiku-local-fixture', 'content': [], 'stop_reason': None, 'stop_sequence': None, 'usage': {'input_tokens': 1, 'output_tokens': 0}}}), ('content_block_start', {'type': 'content_block_start', 'index': 0, 'content_block': initial})]
    if block['type'] == 'tool_use':
        events.append(('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'input_json_delta', 'partial_json': json.dumps(block['input'])}}))
    if block['type'] == 'text':
        events.append(('content_block_delta', {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': block['text']}}))
    events += [('content_block_stop', {'type': 'content_block_stop', 'index': 0}), ('message_delta', {'type': 'message_delta', 'delta': {'stop_reason': reason, 'stop_sequence': None}, 'usage': {'output_tokens': 1}}), ('message_stop', {'type': 'message_stop'})]
    return ''.join(('event: ' + kind + '\ndata: ' + json.dumps(value) + '\n\n' for kind, value in events)).encode()
with tempfile.TemporaryDirectory(prefix='overseer-tstack-helper-permissions-', dir='/private/tmp') as temp:
    root = Path(temp)
    home = root / 'home'
    home.mkdir()
    work = root / 'repo'
    work.mkdir()
    plugin = root / 'plugin'
    shutil.copytree(repo / 'fixtures/mods/upstream/tstack/skills', plugin / 'skills')
    (plugin / '.claude-plugin').mkdir()
    (plugin / '.claude-plugin/plugin.json').write_text(json.dumps({'name': 'tstack', 'version': '1.0.0'}))
    helper = plugin / 'skills/babysit-pr/scripts/pr-wait'
    assert helper.read_bytes() == (repo / 'fixtures/mods/upstream/tstack/skills/babysit-pr/scripts/pr-wait').read_bytes()
    command = shlex.quote(sys.executable) + ' ' + shlex.quote(str(helper)) + ' --help'
    env = {k: os.environ[k] for k in ['PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL'] if k in os.environ}
    env.update(HOME=str(home), CLAUDE_CONFIG_DIR=str(home / '.claude'), XDG_CONFIG_HOME=str(home / 'config'), XDG_DATA_HOME=str(home / 'data'), XDG_CACHE_HOME=str(home / 'cache'), XDG_STATE_HOME=str(home / 'state'), ANTHROPIC_API_KEY='fixture', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', DISABLE_TELEMETRY='1', DISABLE_ERROR_REPORTING='1')
    results = []
    for decision in ['deny', 'allow']:
        captured = []

        class Handler(BaseHTTPRequestHandler):

            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                captured.append(body)
                if len(captured) == 1:
                    raw = stream({'type': 'tool_use', 'id': 'toolu_helper', 'name': 'Bash', 'input': {'command': command, 'description': 'Print pinned helper usage only'}}, 'tool_use')
                else:
                    raw = stream({'type': 'text', 'text': 'Local fixture complete.'}, 'end_turn')
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        current = dict(env)
        current['ANTHROPIC_BASE_URL'] = f'http://127.0.0.1:{server.server_port}'
        binary = args.claude
        client = m.Metadata([binary, '-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'manual', '--model', 'haiku', '--no-chrome', '--no-session-persistence', '--setting-sources', 'project,local', '--plugin-dir', str(plugin)], work, current)
        try:
            request = client.request({'type': 'user', 'message': {'role': 'user', 'content': 'Print the pinned helper usage through the normal tool permission boundary.'}}, lambda row: row.get('type') in ['control_request', 'result'])
            assert request['type'] == 'control_request', request
            native = request['request']
            assert native['subtype'] == 'can_use_tool' and native['tool_name'] == 'Bash', native
            assert native['input']['command'] == command, native
            response = {'behavior': decision}
            if decision == 'allow':
                response['updatedInput'] = native['input']
            else:
                response['message'] = 'Denied by isolated permission test.'
            result = client.request({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': request['request_id'], 'response': response}}, lambda row: row.get('type') == 'result')
            assert result.get('is_error') is False, result
            assert len(captured) == 2, f'case={decision}; requests={len(captured)}; result={result}'
            outputs = [block for message in captured[-1].get('messages', []) for block in (message.get('content', []) if isinstance(message.get('content'), list) else []) if block.get('type') == 'tool_result' and block.get('tool_use_id') == 'toolu_helper']
            assert len(outputs) == 1, outputs
            output = outputs[0]
            text = json.dumps(output.get('content', ''))
            if decision == 'allow':
                assert 'usage: pr-wait' in text and (not output.get('is_error', False)), output
            else:
                assert 'Denied by isolated permission test.' in text and 'usage: pr-wait' not in text, output
            results.append({'owner_decision': decision, 'native_permission_request_before_execution': True, 'helper_usage_returned': decision == 'allow', 'model_requests': len(captured), 'provider': 'loopback synthetic only'})
        finally:
            client.close()
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
    assert not list(work.iterdir()), 'helper help must not change the project'
    assert not (home / '.local/state/pr-wait').exists(), '--help must not create a watcher'
    result = {'version': subprocess.check_output([binary, '--version'], env=env, text=True).strip(), 'cases': results, 'paid_model_turns': 0, 'owner_home_used': False, 'scope': 'Actual installed native Claude permission approval for the exact pinned helper help command. No PR watcher, network GitHub action, model judgment, or other helper authority is certified.'}
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))
