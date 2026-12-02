#!/usr/bin/env python3
"""Installed native skill discovery only. Empty temporary homes; no model turns."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import tempfile
import threading
import time

NAMES = sorted(['babysit-pr', 'council', 'file-pr', 'full-send', 'full-stop', 'leaving-pr-comments', 'modernize', 'sol-loop', 'takeover'])
ROOT = Path(__file__).resolve().parents[2]

class Metadata:
    def __init__(self, argv, cwd, env):
        self.proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.queue = queue.Queue()
        def read():
            for line in self.proc.stdout:
                try: self.queue.put(json.loads(line))
                except ValueError: pass
        self.reader = threading.Thread(target=read, daemon=True)
        self.reader.start()
    def send(self, value):
        self.proc.stdin.write(json.dumps(value) + '\n')
        self.proc.stdin.flush()
    def request(self, value, matches):
        self.send(value)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try: result = self.queue.get(timeout=0.2)
            except queue.Empty:
                if self.proc.poll() is not None: raise AssertionError('native metadata process exited')
                continue
            if matches(result):
                assert 'error' not in result, result
                return result
        raise AssertionError('native metadata request timed out')
    def close(self):
        self.proc.terminate()
        try: self.proc.wait(timeout=3)
        except subprocess.TimeoutExpired: self.proc.kill(); self.proc.wait()
        self.reader.join(timeout=1)


def codex_skills(binary, root, env, install=False, disabled=False):
    args = [binary, 'app-server', '--enable', 'plugins', '--disable', 'remote_plugin']
    if disabled: args += ['-c', 'plugins."tstack@overseer-mods".enabled=false']
    client = Metadata(args, root, env)
    def rpc(i, method, params):
        return client.request({'id': i, 'method': method, 'params': params}, lambda r: r.get('id') == i)['result']
    try:
        rpc(1, 'initialize', {'clientInfo': {'name': 'overseer-skill-qualification', 'version': '1'}, 'capabilities': {'experimentalApi': True}})
        client.send({'method': 'initialized'})
        if install:
            rpc(2, 'plugin/install', {'marketplacePath': str(root / 'market/.agents/plugins/marketplace.json'), 'pluginName': 'tstack'})
        result = rpc(3, 'skills/list', {'cwds': [str(root / 'repo')], 'forceReload': True})
        rows = [s for group in result['data'] for s in group['skills'] if s.get('pluginId') == 'tstack@overseer-mods']
        return rows
    finally: client.close()


def claude_skills(binary, root, env, enabled=True):
    args = [binary, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual', '--setting-sources', 'project,local']
    if enabled: args += ['--plugin-dir', str(root / 'market/plugins/tstack')]
    client = Metadata(args, root / 'repo', env)
    try:
        result = client.request({'type': 'control_request', 'request_id': 'metadata', 'request': {'subtype': 'initialize'}}, lambda r: r.get('type') == 'control_response')
        response = result['response']
        assert response['subtype'] == 'success', result
        return [r for r in response['response']['commands'] if r['name'].startswith('tstack:')]
    finally: client.close()



def opencode_skills(binary, root, env, enabled=True):
    private = dict(env)
    private.update(OPENCODE_DISABLE_AUTOUPDATE='1', OPENCODE_DISABLE_MODELS_FETCH='1',
        OPENCODE_CONFIG_CONTENT=json.dumps({'enabled_providers': [], 'permission': {'skill': 'ask'},
            'skills': {'paths': [str(root / 'market/plugins/tstack/skills')] if enabled else [], 'urls': []}}))
    probe = subprocess.run([binary, 'debug', 'skill'], cwd=root / 'repo', env=private,
        capture_output=True, text=True, timeout=30, check=True)
    return json.loads(probe.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--codex', default='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')
    parser.add_argument('--claude', default=shutil.which('claude'))
    parser.add_argument('--opencode', default=shutil.which('opencode') or str(Path.home() / '.opencode/bin/opencode'))
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    assert args.claude and Path(args.codex).exists(), 'installed Codex and Claude required'
    with tempfile.TemporaryDirectory(prefix='overseer-skills-metadata-') as temp:
        root = Path(temp); home = root / 'home'; config = home / '.codex'; config.mkdir(parents=True)
        repo = root / 'repo'; repo.mkdir()
        plugin = root / 'market/plugins/tstack'; plugin.mkdir(parents=True)
        shutil.copytree(ROOT / 'fixtures/mods/upstream/tstack/skills', plugin / 'skills')
        (plugin / 'plugin.json').write_text(json.dumps({'name': 'tstack', 'version': '1.0.0', 'description': 'Reviewed pinned tstack skills'}))
        (plugin / '.claude-plugin').mkdir()
        (plugin / '.claude-plugin/plugin.json').write_text((plugin / 'plugin.json').read_text())
        catalog = root / 'market/.agents/plugins/marketplace.json'; catalog.parent.mkdir(parents=True)
        catalog.write_text(json.dumps({'name': 'overseer-mods', 'plugins': [{'name': 'tstack', 'source': {'source': 'local', 'path': './plugins/tstack'}, 'policy': {'installation': 'AVAILABLE', 'authentication': 'ON_INSTALL'}, 'category': 'Productivity'}]}))
        cfg = config / 'config.toml'
        cfg.write_text('[marketplaces.overseer-mods]\nsource=' + json.dumps(str(root / 'market')) + '\nsource_type="local"\n[plugins."tstack@overseer-mods"]\nenabled=true\n')
        before = cfg.read_bytes()
        env = {key: os.environ[key] for key in ['PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SHELL'] if key in os.environ}
        env.update(XDG_CONFIG_HOME=str(home / 'config'), XDG_CACHE_HOME=str(home / 'cache'), XDG_DATA_HOME=str(home / 'data'), XDG_STATE_HOME=str(home / 'state'))
        env.update(HOME=str(home), CODEX_HOME=str(config), CLAUDE_CONFIG_DIR=str(home / '.claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', ANTHROPIC_API_KEY='fixture', ANTHROPIC_BASE_URL='http://127.0.0.1:9')
        initial = codex_skills(args.codex, root, env)
        assert not initial, 'enabled configuration alone must not masquerade as installation'
        installed = codex_skills(args.codex, root, env, install=True)
        assert sorted(s['name'] for s in installed if s['enabled']) == ['tstack:' + n for n in NAMES]
        fingerprints = {}
        for row in installed:
            path = Path(row['path']); skill = row['name'].split(':', 1)[1]
            assert path.read_bytes() == (plugin / 'skills' / skill / 'SKILL.md').read_bytes()
            fingerprints[skill] = hashlib.sha256(path.read_bytes()).hexdigest()
            if skill == 'babysit-pr': assert (path.parent / 'scripts/pr-wait').read_bytes() == (plugin / 'skills/babysit-pr/scripts/pr-wait').read_bytes()
            if skill == 'full-stop': assert (path.parent / '../full-send/SKILL.md').is_file()
        disabled = codex_skills(args.codex, root, env, disabled=True)
        codex_override_disables = not [s for s in disabled if s['enabled']]
        claude = claude_skills(args.claude, root, env)
        assert sorted(r['name'] for r in claude) == ['tstack:' + n for n in NAMES]
        assert not claude_skills(args.claude, root, env, enabled=False)
        opencode = opencode_skills(args.opencode, root, env)
        selected = [row for row in opencode if row['name'] in NAMES]
        assert sorted(row['name'] for row in selected) == NAMES
        for row in selected:
            entry = Path(row['location'])
            assert entry.read_bytes() == (plugin / 'skills' / row['name'] / 'SKILL.md').read_bytes()
            if row['name'] == 'babysit-pr': assert (entry.parent / 'scripts/pr-wait').is_file()
            if row['name'] == 'full-stop': assert (entry.parent / '../full-send/SKILL.md').is_file()
        assert not [row for row in opencode_skills(args.opencode, root, env, enabled=False) if row['name'] in NAMES]
        assert cfg.read_bytes() == before, 'native configuration bytes changed unexpectedly'
        assert not list(repo.iterdir()), 'metadata discovery wrote the repository'
        result = {'codex_version': subprocess.check_output([args.codex, '--version'], env=env, text=True).strip(), 'claude_version': subprocess.check_output([args.claude, '--version'], env=env, text=True).strip(), 'opencode_version': subprocess.check_output([args.opencode, '--version'], env=env, text=True).strip(), 'skill_names': NAMES, 'entrypoint_sha256': fingerprints, 'checks': ['Codex enabled-but-uninstalled absent', 'Codex installed nine native skills', 'Codex support and sibling paths intact', 'Claude session-only plugin exposes nine skills', 'Claude without plugin exposes none', 'OpenCode private paths expose nine skills with support and sibling paths intact', 'OpenCode without private paths exposes no tstack skills', 'configuration unchanged', 'repository untouched'], 'codex_launch_override_disables': codex_override_disables, 'qualification': 'partial: metadata discovery only', 'model_turns': 0, 'owner_home_used': False, 'limits': 'Codex uses disposable installation here; production cache isolation remains unqualified. Installed plugin state can override enabled=false at launch; never claim an off boundary from configuration alone. No helper execution or paid model behavior is certified.'}
        if args.output: args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps(result, indent=2))

if __name__ == '__main__': main()
