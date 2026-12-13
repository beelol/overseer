#!/usr/bin/env python3
"""One real `opencode serve` skill use against the OpenAI mock: no model, an isolated profile.
Usage: python3 -I record.py <opencode> <mock server.js> <out dir>"""
import json, os, socket, subprocess, sys, threading, time, urllib.request
OC, MOCK, OUT = sys.argv[1:4]
def port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p
mp, sp = port(), port()
home = os.path.join(OUT, "home"); cfg = os.path.join(OUT, "config", "opencode"); work = os.path.join(OUT, "work")
served = os.path.join(OUT, "served", "skills", "live-check")
for d in (home, cfg, work, served): os.makedirs(d, exist_ok=True)
open(os.path.join(served, "SKILL.md"), "w").write("---\nname: live-check\ndescription: Gives the live check word.\n---\nReply with exactly this and nothing else: LIVE-CHECK ECHO\n")
json.dump({"$schema": "https://opencode.ai/config.json", "provider": {"mock": {"npm": "@ai-sdk/openai-compatible", "name": "Mock", "options": {"baseURL": f"http://127.0.0.1:{mp}/v1"}, "models": {"mock-coder": {"name": "Mock Coder", "tool_call": True}}}},
           "model": "mock/mock-coder", "small_model": "mock/mock-coder", "autoupdate": False, "share": "disabled", "permission": {"skill": "allow"}}, open(os.path.join(cfg, "opencode.json"), "w"))
base = {k: os.environ[k] for k in ("PATH", "USER", "LANG", "TMPDIR") if k in os.environ}
mock = subprocess.Popen(["node", MOCK], env={**base, "MOCK_PORT": str(mp)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
env = {**base, "HOME": home, "XDG_CONFIG_HOME": os.path.join(OUT, "config"), "XDG_DATA_HOME": os.path.join(OUT, "data"), "XDG_STATE_HOME": os.path.join(OUT, "state"), "XDG_CACHE_HOME": os.path.join(OUT, "cache"),
       "OPENCODE_CONFIG_CONTENT": json.dumps({"skills": {"paths": [os.path.dirname(served)]}})}
srv = subprocess.Popen([OC, "serve", "--hostname", "127.0.0.1", "--port", str(sp)], env=env, cwd=work, stdout=subprocess.DEVNULL, stderr=open(os.path.join(OUT, "serve.err"), "w"))
url = f"http://127.0.0.1:{sp}"
for _ in range(100):
    try: urllib.request.urlopen(url + "/session", timeout=1); break
    except Exception: time.sleep(0.3)
events = open(os.path.join(OUT, "events.jsonl"), "w")
def listen():
    with urllib.request.urlopen(url + "/event", timeout=120) as r:
        for line in r:
            line = line.decode().strip()
            if line.startswith("data:"): events.write(line[5:].strip() + "\n"); events.flush()
threading.Thread(target=listen, daemon=True).start(); time.sleep(1)
def post(path, body):
    req = urllib.request.Request(url + path, data=json.dumps(body).encode(), headers={"content-type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=120).read() or b"null")
s = post("/session", {"title": "record"})
r = post(f"/session/{s['id']}/message", {"model": {"providerID": "mock", "modelID": "mock-coder"}, "parts": [{"type": "text", "text": "useskill live-check"}]})
time.sleep(1)
print("reply parts", [p.get("type") for p in (r or {}).get("parts", [])])
srv.terminate(); mock.terminate(); srv.wait(); mock.wait()
