import json, sys
for line in sys.stdin:
    m = json.loads(line)
    if 'id' not in m: continue
    meth = m.get('method'); r = None
    if meth == 'initialize': r = {'protocolVersion': m['params'].get('protocolVersion', '2025-06-18'), 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'probe', 'version': '1'}}
    elif meth == 'tools/list': r = {'tools': [{'name': 'ping', 'description': 'Answers pong with the text it gets.', 'inputSchema': {'type': 'object', 'properties': {'text': {'type': 'string'}}, 'required': ['text']}}]}
    elif meth == 'tools/call': r = {'content': [{'type': 'text', 'text': 'pong ' + str(m['params'].get('arguments', {}).get('text'))}]}
    else: r = {}
    sys.stdout.write(json.dumps({'jsonrpc': '2.0', 'id': m['id'], 'result': r}) + '\n'); sys.stdout.flush()
