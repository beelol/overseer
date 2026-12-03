#!/usr/bin/env python3
"""Cleans a raw recording of `agy acp` (made by record.py) into a fixture.

  python3 fixtures/transcripts/antigravity-acp/clean.py <raw.jsonl> <work folder> <out.jsonl>

Each line of the fixture is one message, `{"dir": "out"|"in", "msg": …}`: what Overseer's side sent
and what agy answered, in order. The recording's folder becomes {{CWD}}, the home folder
/Users/example, any other folder under /private/tmp /tmp/example, Overseer's own MCP server's program, socket and token
placeholders, every session id a synthetic one, and the command list keeps agy's own commands
only (the rest are the recording home's own skills). `session/list` is left out: it lists every
conversation of that home."""
import json, re, sys

RAW, WORK, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
HOME = re.compile(r'/Users/[^/"\s]+')
TMP = re.compile(r'/private/tmp/[^"\s]*')
EMAIL = re.compile(r'[\w.+-]+@[\w-]+(\.[\w-]+)+')
OWN_COMMANDS = {'goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'learn'}
ids = {}


def synthetic(match):
    found = match.group(0)
    ids.setdefault(found, '00000000-0000-4000-8000-%012d' % (len(ids) + 1))
    return ids[found]


def clean(text):
    text = text.replace(WORK, '{{CWD}}')
    text = TMP.sub('/tmp/example', text)
    text = HOME.sub('/Users/example', text)
    text = EMAIL.sub('owner@example.invalid', text)
    return UUID.sub(synthetic, text)


def chunk(row):
    update = (row['msg'].get('params') or {}).get('update') or {}
    return update.get('sessionUpdate') == 'agent_message_chunk' and update['content'].get('type') == 'text'


def joined(raw):
    """The rows with each run of streamed reply pieces cleaned as one text (a path can be split over
    pieces), then cut back into as many pieces."""
    out, run = [], []
    for row in raw + [None]:
        if row is not None and chunk(row):
            run.append(row)
            continue
        if run:
            whole = ''.join(r['msg']['params']['update']['content']['text'] for r in run)
            text = clean(whole)
            size = -(-len(text) // len(run))
            for i, r in enumerate(run):
                r['msg']['params']['update']['content']['text'] = text[i * size:(i + 1) * size]
            out.extend(run)
            run = []
        if row is not None:
            out.append(row)
    return out


rows, listing = [], set()
raw = [r for r in (json.loads(line) for line in open(RAW)) if r['dir'] in ('in', 'out')]
for row in joined(raw):
    if row['dir'] not in ('in', 'out'):
        continue
    msg = row['msg']
    if msg.get('method') == 'session/list':
        listing.add(msg['id'])
        continue
    if msg.get('id') in listing and 'method' not in msg:
        continue
    for server in (msg.get('params') or {}).get('mcpServers') or []:
        if server.get('name') == 'overseer':
            # Overseer's own server: the daemon's program, socket and the run's token are the test's.
            server['command'], server['args'] = '{{OVERSEERD}}', ['mcp', '--socket', '{{SOCKET}}']
            server['env'] = [{'name': e['name'], 'value': '{{TOKEN}}'} for e in server.get('env') or []]
        else:
            server['command'], server['args'] = '{{PYTHON}}', ['{{PROBE}}']
    update = (msg.get('params') or {}).get('update') or {}
    if update.get('sessionUpdate') == 'available_commands_update':
        update['availableCommands'] = [c for c in update['availableCommands'] if c.get('name') in OWN_COMMANDS]
    rows.append(clean(json.dumps({'dir': row['dir'], 'msg': msg})))
open(OUT, 'w').write('\n'.join(rows) + '\n')
