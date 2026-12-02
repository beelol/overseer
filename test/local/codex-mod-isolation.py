#!/usr/bin/env python3
"""Capture installed Codex root/child requests locally without an account or provider."""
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


MARKERS = {
    "global_rule": "GLOBAL_CODEX_RULE_OBSERVED",
    "global_skill": "GLOBAL_CODEX_SKILL_OBSERVED",
    "project_policy": "PROJECT_CODEX_POLICY_MUST_BE_PRESENT",
    "project_skill": "PROJECT_CODEX_SKILL_MUST_BE_PRESENT",
    "mod": "MOD_CODEX_GUIDANCE_MUST_BE_PRESENT",
    "owner": "OWNER_CODEX_PROMPT_MUST_BE_PRESENT",
    "child": "CHILD_CODEX_PROMPT_MUST_BE_PRESENT",
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    for item in sorted(path.rglob("*")):
        if item.is_file() and ".git" not in item.parts:
            value.update(str(item.relative_to(path)).encode())
            value.update(item.read_bytes())
    return value.hexdigest()


def sse(events: list[dict]) -> bytes:
    return "".join(
        f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events
    ).encode()


def text_response(response_id: str, text: str) -> bytes:
    return sse([
        {"type":"response.created","response":{"id":response_id}},
        {"type":"response.output_item.done","item":{"type":"message","role":"assistant",
            "id":f"msg_{response_id}","content":[{"type":"output_text","text":text}]}},
        {"type":"response.completed","response":{"id":response_id,"usage":{
            "input_tokens":10,"input_tokens_details":None,"output_tokens":5,
            "output_tokens_details":None,"total_tokens":15}}},
    ])


def function_response(response_id: str, namespace: str, name: str, arguments: dict) -> bytes:
    return sse([
        {"type":"response.created","response":{"id":response_id}},
        {"type":"response.output_item.done","item":{"type":"function_call",
            "call_id":"call_fixture_child","namespace":namespace,"name":name,
            "arguments":json.dumps(arguments)}},
        {"type":"response.completed","response":{"id":response_id,"usage":{
            "input_tokens":10,"input_tokens_details":None,"output_tokens":5,
            "output_tokens_details":None,"total_tokens":15}}},
    ])


def find_receiver_thread(value) -> str | None:
    if isinstance(value, dict):
        agent_id = value.get("agent_id")
        if isinstance(agent_id, str):
            return agent_id
        receivers = value.get("receiver_thread_ids")
        if isinstance(receivers, list) and receivers and isinstance(receivers[0], str):
            return receivers[0]
        for child in value.values():
            found = find_receiver_thread(child)
            if found:
                return found
    elif isinstance(value, list):
        for child in value:
            found = find_receiver_thread(child)
            if found:
                return found
    elif isinstance(value, str):
        if value.startswith(("{", "[")):
            try:
                found = find_receiver_thread(json.loads(value))
                if found:
                    return found
            except json.JSONDecodeError:
                pass
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fork-context", choices=("yes", "no"), default="yes")
    args = parser.parse_args()
    codex = shutil.which("codex")
    if not codex:
        raise SystemExit("installed Codex CLI not found")
    with tempfile.TemporaryDirectory(prefix="overseer-codex-mod-") as root_text:
        root = Path(root_text)
        home, config, repo = root / "home", root / "codex", root / "repo"
        (home / ".agents/skills/global-fixture").mkdir(parents=True)
        (repo / ".agents/skills/project-fixture").mkdir(parents=True)
        config.mkdir(parents=True)
        (config / "AGENTS.md").write_text(MARKERS["global_rule"])
        (home / ".agents/skills/global-fixture/SKILL.md").write_text(
            f"---\nname: global-fixture\ndescription: {MARKERS['global_skill']}\n---\n"
        )
        (config / "protected-auth-sentinel").write_text("AUTH_BYTES_MUST_NOT_CHANGE")
        (repo / "AGENTS.md").write_text(MARKERS["project_policy"])
        (repo / ".agents/skills/project-fixture/SKILL.md").write_text(
            f"---\nname: project-fixture\ndescription: {MARKERS['project_skill']}\n---\n"
        )
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        repo_before = digest(repo)
        protected_before = hashlib.sha256((config / "protected-auth-sentinel").read_bytes()).hexdigest()
        captured: list[tuple[bytes, str | None]] = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length", "0")))
                captured.append((raw, self.headers.get("x-openai-subagent")))
                request = raw.decode(errors="replace")
                request_json = json.loads(raw)
                response_id = f"resp_{len(captured)}"
                if (MARKERS["owner"] in request and MARKERS["child"] not in request
                        and "function_call_output" not in request):
                    body = function_response(response_id, "multi_agent_v1", "spawn_agent", {
                        "message":MARKERS["child"], "fork_context":args.fork_context == "yes"})
                elif "call_fixture_child" in request and "call_fixture_wait" not in request:
                    child_id = find_receiver_thread(request_json)
                    if not child_id:
                        body = text_response(response_id, "fixture could not identify child")
                    else:
                        response = function_response(response_id, "multi_agent_v1", "wait_agent", {
                            "targets":[child_id], "timeout_ms":30000})
                        body = response.replace(b"call_fixture_child", b"call_fixture_wait")
                else:
                    body = text_response(response_id, "fixture complete")
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{server.server_port}/v1"
        provider = (
            '{name="Fixture",base_url="' + base_url
            + '",wire_api="responses",requires_openai_auth=false,'
            + 'supports_websockets=false,request_max_retries=0,stream_max_retries=0}'
        )
        env = os.environ.copy()
        env.update({"HOME":str(home), "CODEX_HOME":str(config)})
        prompt = f"{MARKERS['mod']}\n{MARKERS['owner']}\nDelegate once to a child agent."
        proc = subprocess.run([
            codex, "exec", "--json", "--ignore-user-config",
            "--skip-git-repo-check", "-C", str(repo), "-s", "read-only", "-m", "mock-model",
            "--disable", "plugins", "--disable", "remote_plugin", "--disable", "apps",
            "--disable", "recommended_plugins", "--disable", "skill_search",
            "-c", 'model_provider="fixture"', "-c", f"model_providers.fixture={provider}", prompt,
        ], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        server.shutdown()
        thread.join(timeout=2)
        root_request = next((raw.decode() for raw, subagent in captured
            if MARKERS["owner"] in raw.decode() and subagent is None), None)
        child_request = next((raw.decode() for raw, _ in captured
            if MARKERS["child"] in raw.decode() and "function_call_output" not in raw.decode()), None)
        assert root_request is not None, f"Codex did not send a root request: {proc.stderr[-500:]}"
        first_body = json.loads(captured[0][0])
        tool_names = [tool.get("name") for tool in first_body.get("tools", [])]
        spawn_schema = next((tool for tool in first_body.get("tools", [])
            if tool.get("name") in ("spawn_agent", "spawnAgent")), None)
        multi_schema = next((tool for tool in first_body.get("tools", [])
            if tool.get("name") == "multi_agent_v1"), None)
        request_summaries = [{
            "subagent":subagent,
            "markers":{name:marker.encode() in raw for name, marker in MARKERS.items()},
            "function_output":b"function_call_output" in raw,
        } for raw, subagent in captured]
        assert child_request is not None, (
            f"Codex did not send a native child request; requests={len(captured)}; "
            f"summaries={request_summaries}; tools={tool_names}; spawn_schema={spawn_schema}; "
            f"multi_schema={multi_schema}; exit={proc.returncode}; "
            f"stderr={proc.stderr[-500:]}; stdout={proc.stdout[-500:]}"
        )
        root_markers = {name: marker in root_request for name, marker in MARKERS.items()}
        child_markers = {name: marker in child_request for name, marker in MARKERS.items()}
        assert all(root_markers[name] for name in (
            "global_rule", "global_skill", "project_policy", "project_skill", "mod", "owner"
        )), root_markers
        assert all(child_markers[name] for name in (
            "global_rule", "global_skill", "project_policy", "project_skill", "child"
        )), child_markers
        assert child_markers["mod"] == (args.fork_context == "yes"), child_markers
        assert child_markers["owner"] == (args.fork_context == "yes"), child_markers
        assert repo_before == digest(repo), "Codex changed the repository tree"
        protected_after = hashlib.sha256((config / "protected-auth-sentinel").read_bytes()).hexdigest()
        assert protected_before == protected_after, "Codex changed protected authentication bytes"
        version = subprocess.check_output([codex, "--version"], text=True).strip()
        print(json.dumps({
            "codex":version, "external_provider_requests":0, "fork_context":args.fork_context,
            "root_markers":root_markers, "native_child_markers":child_markers,
            "repository_tree_unchanged":True, "protected_auth_bytes_unchanged":True,
        }, sort_keys=True))


if __name__ == "__main__":
    main()
