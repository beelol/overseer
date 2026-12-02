#!/usr/bin/env python3
"""Turns the live recording run's captures into the replayed accounts, redacted.

  python3 fixtures/recorded-accounts/record.py <captures folder>

The captures (run.raw_output after each turn, profile.status before) come from an isolated dev
instance with its own vault, never the owner's logins. Written here: what the harness printed,
in order, with every email, token, account, user, request, message, session and thread id, UUID,
timestamp, path and ray id replaced; the sign-in read reduced to its plan. Lines Overseer itself
keeps private ("[private native protocol frame]") and the harness's stderr are left out."""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ACCOUNTS = {'Work ChatGPT': ('work-chatgpt', 'codex'), 'Work Claude': ('work-claude', 'claude'),
            'Personal ChatGPT': ('personal-chatgpt', 'codex'), 'Personal Claude': ('personal-claude', 'claude')}
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
EMAIL = re.compile(r'[\w.+-]+@[\w-]+(\.[\w-]+)+')
PATH = re.compile(r'(/private/tmp|/tmp|/Users|/var/folders)[^"\s,)]*')
RAY = re.compile(r'(cf-ray: )[0-9a-f]+(-\w+)?')
REQ = re.compile(r'\b(req|msg|toolu|request)_[A-Za-z0-9]+')
# Claude Code's init lists what this machine has installed; only the harness's own facts stay.
INIT_KEEP = {'type', 'subtype', 'cwd', 'session_id', 'tools', 'model', 'permissionMode', 'apiKeySource', 'claude_code_version', 'output_style', 'uuid'}

def scrub_text(s, name):
    s = EMAIL.sub(f'{name}@example.invalid', s)
    s = RAY.sub(r'\1redacted', s)
    s = REQ.sub(lambda m: m.group(1) + '_redacted', s)
    s = PATH.sub('{{CWD}}', s)
    return UUID.sub('00000000-0000-4000-8000-000000000000', s)

def scrub(v, name, now_s, key=None):
    if isinstance(v, dict):
        if v.get('type') == 'system' and v.get('subtype') == 'init':
            v = {k: x for k, x in v.items() if k in INIT_KEEP}
        out = {}
        for k, x in v.items():
            if k in ('session_id', 'thread_id', 'threadId'): out[k] = '{{SESSION}}'
            elif k in ('cwd', 'original_cwd'): out[k] = '{{CWD}}'
            elif k == 'timestamp': out[k] = '2026-01-01T00:00:00.000Z'
            elif k == 'resetsAt' and isinstance(x, (int, float)): out[k] = f'{{{{RESET:+{int(x - now_s)}}}}}'
            elif k in ('uuid', 'request_id', 'id') and isinstance(x, str): out[k] = scrub_text(x, name) if x.startswith('item_') else f'redacted-{k}'
            else: out[k] = scrub(x, name, now_s, k)
        return out
    if isinstance(v, list): return [scrub(x, name, now_s) for x in v]
    if isinstance(v, str): return scrub_text(v, name)
    return v

def lines_of(capture, name):
    raw = json.load(open(capture))
    rows = sorted(raw['lines'], key=lambda l: l.get('t', 0))
    out = []
    for l in rows:
        if l.get('s') != 'o' or l['d'].startswith('['): continue
        try: j = json.loads(l['d'])
        except ValueError: continue
        out.append(json.dumps(scrub(j, name, (l.get('t') or 0) / 1000), separators=(',', ':')))
    return out

def main(cap):
    for label, (name, h) in ACCOUNTS.items():
        d = os.path.join(HERE, name, h); os.makedirs(d, exist_ok=True)
        for old in os.listdir(d):
            if old.startswith('turn-'): os.remove(os.path.join(d, old))
        n = 1
        while os.path.exists(os.path.join(cap, f'{label}-turn-{n}.raw.json')):
            open(os.path.join(d, f'turn-{n}.jsonl'), 'w').write('\n'.join(lines_of(os.path.join(cap, f'{label}-turn-{n}.raw.json'), name)) + '\n')
            n += 1
        status = json.load(open(os.path.join(cap, f'{label}-status.raw.json')))
        plan = (status.get('identity') or {}).get('plan')
        ident = json.load(open(os.path.join(HERE, name, 'identity.json'))) if os.path.exists(os.path.join(HERE, name, 'identity.json')) else {}
        ident.pop('seed', None)
        ident['recorded'] = 'live, 2026-11-24, redacted'
        if h == 'claude':
            ident['claude_auth_status'] = {'loggedIn': True, 'authMethod': status.get('method') or 'claude.ai', 'email': f'{name}@example.invalid', 'subscriptionType': plan}
            ident['version'] = f"{status.get('version') or ''}".strip() or ident.get('version')
        else:
            ident['codex_account'] = {'type': 'chatgpt', 'email': f'{name}@example.invalid', 'planType': plan}
        json.dump(ident, open(os.path.join(HERE, name, 'identity.json'), 'w'), indent=2); open(os.path.join(HERE, name, 'identity.json'), 'a').write('\n')
        # The signed-out answer is the harness's own (recorded from an empty login), the same for
        # every account of that harness.
        so = os.path.join(cap, f'signed-out-{h}-turn-1.raw.json')
        if os.path.exists(so): open(os.path.join(d, 'signed-out.jsonl'), 'w').write('\n'.join(lines_of(so, name)) + '\n')
        print(label, '->', name, n - 1, 'turns', 'plan', plan)

if __name__ == '__main__':
    main(sys.argv[1])
