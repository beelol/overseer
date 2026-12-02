#!/usr/bin/env python3
"""Capture one installed Claude request locally; no provider or owner profile is used."""
from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time


MARKERS = {
    "global_rule": "GLOBAL_USER_RULE_MUST_BE_ABSENT",
    "global_skill": "GLOBAL_USER_SKILL_MUST_BE_ABSENT",
    "project_policy": "PROJECT_POLICY_MUST_BE_PRESENT",
    "project_security": "PROJECT_SECURITY_RULE_MUST_BE_PRESENT",
    "project_skill": "PROJECT_SKILL_MUST_BE_PRESENT",
    "mod": "MOD_GUIDANCE_MUST_BE_PRESENT",
    "owner": "OWNER_PROMPT_MUST_BE_PRESENT",
    "child": "CHILD_PROMPT_MUST_BE_PRESENT",
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    for item in sorted(path.rglob("*")):
        if item.is_file():
            value.update(str(item.relative_to(path)).encode())
            value.update(item.read_bytes())
    return value.hexdigest()


def stream_response(block: dict, stop_reason: str) -> bytes:
    start_block = dict(block)
    if block["type"] == "tool_use":
        start_block["input"] = {}
    events = [
        ("message_start", {"type":"message_start","message":{"id":"msg_fixture","type":"message","role":"assistant","model":"claude-haiku-fixture","content":[],"stop_reason":None,"stop_sequence":None,"usage":{"input_tokens":10,"output_tokens":0}}}),
        ("content_block_start", {"type":"content_block_start","index":0,"content_block":start_block}),
    ]
    if block["type"] == "tool_use":
        events.append(("content_block_delta", {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":json.dumps(block["input"])}}))
    else:
        events.append(("content_block_delta", {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":block["text"]}}))
    events.extend([
        ("content_block_stop", {"type":"content_block_stop","index":0}),
        ("message_delta", {"type":"message_delta","delta":{"stop_reason":stop_reason,"stop_sequence":None},"usage":{"output_tokens":5}}),
        ("message_stop", {"type":"message_stop"}),
    ])
    return "".join(f"event: {event}\ndata: {json.dumps(data)}\n\n" for event, data in events).encode()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--native-child", action="store_true")
    args = parser.parse_args()
    claude = shutil.which("claude")
    if not claude:
        raise SystemExit("installed Claude CLI not found")
    with tempfile.TemporaryDirectory(prefix="overseer-claude-mod-") as root_text:
        root = Path(root_text)
        config, repo = root / "config", root / "repo"
        (config / "skills/global-fixture").mkdir(parents=True)
        (repo / ".claude/rules").mkdir(parents=True)
        (repo / ".claude/skills/project-fixture").mkdir(parents=True)
        (config / "CLAUDE.md").write_text(MARKERS["global_rule"])
        (config / "skills/global-fixture/SKILL.md").write_text(MARKERS["global_skill"])
        (config / "protected-auth-sentinel").write_text("AUTH_BYTES_MUST_NOT_CHANGE")
        (repo / "CLAUDE.md").write_text(MARKERS["project_policy"])
        (repo / ".claude/rules/security.md").write_text(MARKERS["project_security"])
        (repo / ".claude/skills/project-fixture/SKILL.md").write_text(MARKERS["project_skill"])
        protected_before = hashlib.sha256((config / "protected-auth-sentinel").read_bytes()).hexdigest()
        repo_before = digest(repo)
        captured: list[bytes] = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(b"{}")
            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length", "0")))
                captured.append(raw)
                request = raw.decode(errors="replace")
                if args.native_child:
                    if MARKERS["owner"] in request and MARKERS["child"] not in request:
                        block = {"type":"tool_use","id":"toolu_fixture_child","name":"Agent","input":{
                            "description":"qualify child text", "prompt":MARKERS["child"], "subagent_type":"general-purpose"}}
                        body = stream_response(block, "tool_use")
                    else:
                        block = {"type":"text","text":"fixture complete"}
                        body = stream_response(block, "end_turn")
                    self.send_response(200)
                    self.send_header("content-type", "text/event-stream")
                else:
                    body = json.dumps({"type":"error","error":{"type":"invalid_request_error","message":"fixture stop"}}).encode()
                    self.send_response(400)
                    self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers(); self.wfile.write(body)
            def log_message(self, *_):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = os.environ.copy()
        env.update({
            "CLAUDE_CONFIG_DIR": str(config),
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "ANTHROPIC_API_KEY": "fixture",
            "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}",
        })
        proc = subprocess.Popen([
            claude, "-p", "--model", "haiku", "--setting-sources", "project,local",
            "--append-system-prompt", MARKERS["mod"], "--output-format", "json",
            MARKERS["owner"] + ("; delegate once with Agent" if args.native_child else ""),
        ], cwd=repo, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        deadline = time.monotonic() + 30
        def child_captured() -> bool:
            return any(MARKERS["child"].encode() in body and MARKERS["owner"].encode() not in body for body in captured)
        while (
            time.monotonic() < deadline
            and (
                not captured
                or (args.native_child and not child_captured() and proc.poll() is None)
            )
        ):
            time.sleep(0.05)
        proc.terminate()
        try:
            stdout, stderr = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill(); stdout, stderr = proc.communicate()
        server.shutdown(); thread.join(timeout=2)
        if not captured:
            raise AssertionError("Claude did not send a request to the localhost fixture")
        request = captured[0].decode()
        observed = {name: marker in request for name, marker in MARKERS.items()}
        assert not observed["global_rule"] and not observed["global_skill"], observed
        assert all(observed[name] for name in ("project_policy", "project_security", "project_skill", "mod", "owner")), observed
        child_observed = None
        if args.native_child:
            child_request = next((body.decode() for body in captured
                if MARKERS["child"] in body.decode() and MARKERS["owner"] not in body.decode()), None)
            first_body = json.loads(captured[0])
            tool_names = [tool.get("name") for tool in first_body.get("tools", [])]
            agent_schema = next((tool.get("input_schema") for tool in first_body.get("tools", [])
                if tool.get("name") == "Agent"), None)
            request_shapes = []
            for request_body in captured:
                parsed = json.loads(request_body)
                blocks = []
                for message in parsed.get("messages", []):
                    for block in message.get("content", []) if isinstance(message.get("content"), list) else []:
                        blocks.append({key: block.get(key) for key in ("type", "name", "is_error") if key in block})
                        if block.get("type") == "tool_result":
                            blocks[-1]["content"] = str(block.get("content", ""))[:160]
                request_shapes.append(blocks)
            assert child_request is not None, (
                "Claude did not send a native child request to the localhost fixture; "
                f"tools={tool_names}; agent_schema={agent_schema}; request_shapes={request_shapes}; exit={proc.returncode}; "
                f"stderr={stderr[-500:]}; stdout={stdout[-500:]}"
            )
            child_observed = {name: marker in child_request for name, marker in MARKERS.items()}
            assert not child_observed["global_rule"] and not child_observed["global_skill"], child_observed
            assert all(child_observed[name] for name in ("project_policy", "project_security", "project_skill", "child")), child_observed
            assert not child_observed["mod"] and not child_observed["owner"], child_observed
        assert repo_before == digest(repo), "Claude changed the repository tree"
        protected_after = hashlib.sha256((config / "protected-auth-sentinel").read_bytes()).hexdigest()
        assert protected_before == protected_after, "Claude changed protected authentication bytes"
        version = subprocess.check_output([claude, "--version"], text=True).strip()
        print(json.dumps({
            "claude": version,
            "provider_requests": 0,
            "captured_request_sha256": hashlib.sha256(captured[0]).hexdigest(),
            "markers": observed,
            "native_child_markers": child_observed,
            "repository_tree_unchanged": True,
            "protected_auth_bytes_unchanged": True,
        }, sort_keys=True))


if __name__ == "__main__":
    main()
