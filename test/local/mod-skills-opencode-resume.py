#!/usr/bin/env python3
"""Installed native catalog/persistence only: loopback-only mock route, noReply messages."""
import os, json, tempfile, subprocess, socket, time, urllib.request, urllib.error, urllib.parse, shutil, hashlib
from pathlib import Path
import argparse
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--opencode', default=shutil.which('opencode') or str(Path.home() / '.opencode/bin/opencode'))
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
assert Path(args.opencode).is_file(), 'installed OpenCode required'
repo = Path(__file__).resolve().parents[2]
names = sorted(['babysit-pr', 'council', 'file-pr', 'full-send', 'full-stop', 'leaving-pr-comments', 'modernize', 'sol-loop', 'takeover'])
with tempfile.TemporaryDirectory(prefix='overseer-opencode-resumed-skills-', dir='/private/tmp') as temp:
    root = Path(temp)
    home = root / 'home'
    home.mkdir()
    work = root / 'repo'
    work.mkdir()
    skills = root / 'private-skills'
    shutil.copytree(repo / 'fixtures/mods/upstream/tstack/skills', skills)
    env = {k: os.environ[k] for k in ['PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL'] if k in os.environ}
    env.update(HOME=str(home), XDG_CONFIG_HOME=str(home / 'config'), XDG_CACHE_HOME=str(home / 'cache'), XDG_DATA_HOME=str(home / 'data'), XDG_STATE_HOME=str(home / 'state'), OPENCODE_DISABLE_AUTOUPDATE='1', OPENCODE_DISABLE_MODELS_FETCH='1')
    session = None
    observations = []
    for enabled in [True, False, True]:
        current = dict(env)
        current['OPENCODE_CONFIG_CONTENT'] = json.dumps({'enabled_providers': ['mock'], 'model': 'mock/mock-coder', 'small_model': 'mock/mock-coder', 'provider': {'mock': {'npm': '@ai-sdk/openai-compatible', 'options': {'baseURL': 'http://127.0.0.1:9/v1', 'apiKey': 'fixture'}, 'models': {'mock-coder': {'name': 'Fixture metadata only'}}}}, 'permission': {'*': 'deny', 'skill': 'ask'}, 'skills': {'paths': [str(skills)] if enabled else [], 'urls': []}})
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        log = open(root / 'server.log', 'a')
        p = subprocess.Popen([args.opencode, 'serve', '--print-logs', '--pure', '--hostname', '127.0.0.1', '--port', str(port)], cwd=work, env=current, stdout=log, stderr=log, start_new_session=True)

        def api(path, body=None):
            q = '?directory=' + urllib.parse.quote(str(work), safe='')
            request = urllib.request.Request(f'http://127.0.0.1:{port}' + path + q, data=None if body is None else json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    return json.load(response)
            except urllib.error.HTTPError as error:
                raise AssertionError(error.read().decode() + '\nNative log:\n' + (root / 'server.log').read_text()[-9000:] + '\nOther logs:\n' + '\n'.join((p.read_text(errors='replace')[-5000:] for p in home.rglob('*.log')))) from error
        try:
            deadline = time.monotonic() + 20
            while True:
                try:
                    catalog = api('/skill')
                    break
                except (urllib.error.URLError, TimeoutError):
                    assert p.poll() is None, 'native server exited'
                    assert time.monotonic() < deadline, 'native server startup timeout'
                    time.sleep(0.1)
            rows = [row for row in catalog if row['name'] in names]
            actual = sorted((row['name'] for row in rows))
            assert actual == (names if enabled else []), actual
            for row in rows:
                path = Path(row['location'])
                assert path.read_bytes() == (skills / row['name'] / 'SKILL.md').read_bytes()
                if row['name'] == 'babysit-pr':
                    assert (path.parent / 'scripts/pr-wait').is_file()
            if session is None:
                session = api('/session', {'title': 'Private resumed skill catalog'})['id']
            assert api('/session/' + session)['id'] == session
            api('/session/' + session + '/message', {'noReply': True, 'parts': [{'type': 'text', 'text': 'Catalog persistence check only. Do not run a model.'}]})
            messages = api('/session/' + session + '/message')
            assert len(messages) == len(observations) + 1, messages
            assert all((row['info']['role'] == 'user' for row in messages)), 'noReply must not create assistant/model messages'
            observations.append({'enabled': enabled, 'skill_names': actual, 'same_native_session': True, 'stored_user_messages': len(messages), 'assistant_messages': 0, 'entrypoints_match_reviewed_bytes': True})
        finally:
            p.terminate()
            try:
                p.wait(timeout=3)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
            log.close()
    assert not list(work.iterdir()), 'native lifecycle changed project files'
    result = {'version': subprocess.check_output([args.opencode, '--version'], env=env, text=True).strip(), 'observations': observations, 'model_providers_enabled': ['mock (loopback port9 only)'], 'model_turns': 0, 'owner_home_used': False, 'qualification': 'Actual installed native skill catalog and persisted session on/off/on across server restarts. noReply user messages persist; no assistant execution, helper permissions or provider-visible catalog behavior is inferred.'}
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))
