#!/usr/bin/env python3
"""Turns the compaction recordings into the fixtures here, redacted the recorded-accounts way.

  python3 fixtures/harness-compaction/record.py <captures folder>

A capture is `<harness>.raw.json`: what the harness wrote ("lines": time, stream, text), recorded
with one manual compaction on a tiny conversation (see README.md). Written here: every line the
harness wrote, in order, as it wrote it, with the rules of fixtures/recorded-accounts/record.py:
emails, paths, ray ids and session/thread ids replaced, and each UUID or prefixed id (OpenCode's
evt_/prt_/msg_/ses_, Codex's msg_) replaced by a placeholder of its own, so ids that were the same
stay the same and ids that differed stay apart (the replay reads them)."""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = {'codex': ('codex-app-server', 'manual.jsonl'), 'opencode': ('opencode-serve', 'manual.jsonl'), 'claude': ('claude', 'manual.jsonl')}
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
PREFIXED = re.compile(r'\b(evt|prt|msg|ses|toolu|req|request)_[A-Za-z0-9]+')
EMAIL = re.compile(r'[\w.+-]+@[\w-]+(\.[\w-]+)+')
PATH = re.compile(r'(/private/tmp|/tmp|/Users|/var/folders)[^"\s,)]*')
RAY = re.compile(r'(cf-ray: )[0-9a-f]+(-\w+)?')
SESSION_KEYS = ('session_id', 'thread_id', 'threadId', 'sessionID', 'sessionId')

class Ids:
    def __init__(self): self.seen = {}
    def uuid(self, m):
        v = m.group(0)
        if v not in self.seen: self.seen[v] = f'00000000-0000-4000-8000-{len(self.seen) + 1:012d}'
        return self.seen[v]
    def prefixed(self, m):
        v = m.group(0)
        if m.group(1) == 'ses': return '{{SESSION}}'  # a session id, wherever it is written
        if v not in self.seen: self.seen[v] = f'{m.group(1)}_redacted{len(self.seen) + 1}'
        return self.seen[v]

def scrub_text(s, ids):
    s = EMAIL.sub('account@example.invalid', s)
    s = RAY.sub(r'\1redacted', s)
    s = PATH.sub('{{CWD}}', s)
    s = PREFIXED.sub(ids.prefixed, s)
    return UUID.sub(ids.uuid, s)

def scrub(v, ids):
    if isinstance(v, dict):
        out = {}
        for k, x in v.items():
            if k in SESSION_KEYS and isinstance(x, str): out[k] = '{{SESSION}}'
            elif k in ('cwd', 'original_cwd', 'codexHome', 'directory') and isinstance(x, str): out[k] = '{{CWD}}'
            elif k == 'timestamp' and isinstance(x, str): out[k] = '2026-01-01T00:00:00.000Z'
            else: out[k] = scrub(x, ids)
        return out
    if isinstance(v, list): return [scrub(x, ids) for x in v]
    if isinstance(v, str): return scrub_text(v, ids)
    return v

def main(cap):
    for harness, (folder, name) in OUT.items():
        src = os.path.join(cap, f'{harness}.raw.json')
        if not os.path.exists(src): continue
        raw = json.load(open(src))
        ids, out = Ids(), []
        for l in sorted(raw['lines'], key=lambda l: l.get('t', 0)):
            if l.get('s') != 'o': continue
            try: j = json.loads(l['d'])
            except ValueError: continue
            out.append(json.dumps(scrub(j, ids), separators=(',', ':'), ensure_ascii=False))
        if not any('compact_boundary' in l or 'contextCompaction' in l or '"session.compacted"' in l for l in out):
            print(f'{harness}: no compaction in the capture, nothing written'); continue
        os.makedirs(os.path.join(HERE, folder), exist_ok=True)
        open(os.path.join(HERE, folder, name), 'w').write('\n'.join(out) + '\n')
        print(f'{folder}/{name}: {len(out)} lines')

if __name__ == '__main__':
    if len(sys.argv) != 2: sys.exit(__doc__)
    main(sys.argv[1])
