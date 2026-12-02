#!/usr/bin/env python3
"""Qualify the exact installed AC-274 codecs without accounts or paid providers."""
from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time


ROOT = Path(__file__).resolve().parents[2]
CODEX_VERSION = "codex-cli 0.165.0-alpha.1.2"
CLAUDE_VERSION = "2.1.311 (Claude Code)"
FROZEN = ROOT / "fixtures/transcripts/ac274/schemas/codex-0.158.0"
INVENTORY = json.loads((ROOT / "fixtures/transcripts/ac274/current-request-inventory.json").read_text())
ACTION = "printf 'qualified-once\\n' >> ac274-current-harness.txt"


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def command_output(argv: list[str], cwd: Path, env: dict[str, str] | None = None) -> str:
    result = subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=30, check=True)
    return result.stdout.strip().splitlines()[0]



def isolated_environment(root: Path) -> dict[str, str]:
    """Never inherit account tokens, owner homes, profiles or keychain settings."""
    env = {key: os.environ[key] for key in ["PATH", "TMPDIR", "LANG", "USER", "LOGNAME", "SHELL"] if key in os.environ}
    directories = {"HOME": root / "home", "CODEX_HOME": root / "codex-home",
                   "CLAUDE_CONFIG_DIR": root / "config", "XDG_CONFIG_HOME": root / "xdg-config",
                   "XDG_CACHE_HOME": root / "xdg-cache", "XDG_DATA_HOME": root / "xdg-data",
                   "XDG_STATE_HOME": root / "xdg-state"}
    for key, path in directories.items():
        path.mkdir(exist_ok=True)
        env[key] = str(path)
    return env


def qualify_codex(program: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="overseer-ac274-codex-schema-") as output:
        output_path = Path(output)
        env = isolated_environment(output_path)
        version = command_output([str(program), "--version"], output_path, env)
        if version != CODEX_VERSION:
            raise AssertionError(f"expected {CODEX_VERSION}, got {version}")
        if sha(program) != INVENTORY["codex"]["binary_sha256"]:
            raise AssertionError("installed Codex binary differs from the inventoried executable")
        subprocess.run(
            [str(program), "app-server", "generate-json-schema", "--experimental", "--out", output],
            cwd=output_path, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            timeout=30, check=True,
        )
        compared: dict[str, str] = {}
        for prior in sorted(FROZEN.glob("*.json")):
            current = output_path / prior.name
            if not current.exists():
                current = output_path / "v2" / prior.name
            if not current.exists():
                raise AssertionError(f"current schema omitted {prior.name}")
            if current.read_bytes() != prior.read_bytes():
                raise AssertionError(f"current schema changed {prior.name}")
            compared[prior.name] = sha(current)
        server_requests = json.loads((output_path / "ServerRequest.json").read_text())
        request_methods = sorted(choice["properties"]["method"]["enum"][0]
                                 for choice in server_requests["oneOf"])
        expected_methods = sorted(INVENTORY["codex"]["requests"])
        if request_methods != expected_methods:
            raise AssertionError(f"Codex request inventory changed: {request_methods}")
        return {
            "version": version,
            "binary_sha256": sha(program),
            "schemas_compared": len(compared),
            "schemas": compared,
            "request_inventory": INVENTORY["codex"]["requests"],
        }


def stream_response(block: dict, stop_reason: str) -> bytes:
    start = dict(block)
    if block["type"] == "tool_use":
        start["input"] = {}
    events = [
        ("message_start", {"type": "message_start", "message": {
            "id": "msg_ac274_fixture", "type": "message", "role": "assistant",
            "model": "claude-haiku-local-fixture", "content": [], "stop_reason": None,
            "stop_sequence": None, "usage": {"input_tokens": 8, "output_tokens": 0}}}),
        ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": start}),
    ]
    if block["type"] == "tool_use":
        events.append(("content_block_delta", {"type": "content_block_delta", "index": 0,
            "delta": {"type": "input_json_delta", "partial_json": json.dumps(block["input"])}}))
    else:
        events.append(("content_block_delta", {"type": "content_block_delta", "index": 0,
            "delta": {"type": "text_delta", "text": block["text"]}}))
    events.extend([
        ("content_block_stop", {"type": "content_block_stop", "index": 0}),
        ("message_delta", {"type": "message_delta", "delta": {
            "stop_reason": stop_reason, "stop_sequence": None}, "usage": {"output_tokens": 5}}),
        ("message_stop", {"type": "message_stop"}),
    ])
    return "".join(f"event: {event}\ndata: {json.dumps(body)}\n\n" for event, body in events).encode()


def qualify_claude(program: Path) -> dict:
    with tempfile.TemporaryDirectory(prefix="overseer-ac274-claude-") as root_text:
        root = Path(root_text)
        config, repo = root / "config", root / "repo"
        config.mkdir(); repo.mkdir()
        sentinel = config / "protected-auth-sentinel"
        sentinel.write_text("AUTH_BYTES_MUST_NOT_CHANGE")
        sentinel_before = sha(sentinel)
        captured: list[dict] = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(b"{}")

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length", "0")))
                body = json.loads(raw)
                captured.append({"path": self.path, "body": body})
                if len(captured) == 1:
                    response = stream_response({"type": "tool_use", "id": "toolu_ac274",
                        "name": "Bash", "input": {"command": ACTION, "description": "AC-274 local fixture"}},
                        "tool_use")
                else:
                    response = stream_response({"type": "text", "text": "fixture complete"}, "end_turn")
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(response)))
                self.end_headers(); self.wfile.write(response)

            def log_message(self, *_):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        env = isolated_environment(root)
        env.update({
            "CLAUDE_CONFIG_DIR": str(config),
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "ANTHROPIC_API_KEY": "fixture",
            "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}",
        })
        version = command_output([str(program), "--version"], repo, env)
        if version != CLAUDE_VERSION:
            raise AssertionError(f"expected {CLAUDE_VERSION}, got {version}")
        if sha(program) != INVENTORY["claude"]["binary_sha256"]:
            raise AssertionError("installed Claude binary differs from the inventoried executable")
        request_subtypes = sorted(set(match.decode() for match in re.findall(
            rb'sendRequest\(\{subtype:"([A-Za-z0-9_]+)"', program.read_bytes())))
        expected_subtypes = sorted(INVENTORY["claude"]["requests"])
        if request_subtypes != expected_subtypes:
            raise AssertionError(f"Claude request inventory changed: {request_subtypes}")
        help_text = subprocess.run([str(program), "--help"], cwd=repo, env=env,
                                   stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                   timeout=30, check=True).stdout
        if "keychain are never read" not in help_text:
            raise AssertionError("installed --bare contract no longer proves keychain isolation")
        proc = subprocess.Popen([
            str(program), "-p", "--output-format", "stream-json", "--input-format", "stream-json",
            "--bare", "--verbose", "--permission-prompt-tool", "stdio", "--permission-mode", "manual",
            "--model", "haiku", "--no-chrome", "--no-session-persistence",
            "--setting-sources", "project,local",
        ], cwd=repo, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, bufsize=1)
        assert proc.stdin and proc.stdout and proc.stderr
        lines: queue.Queue[str] = queue.Queue()

        def read_stdout() -> None:
            for line in proc.stdout:
                lines.put(line)

        reader = threading.Thread(target=read_stdout, daemon=True)
        reader.start()
        proc.stdin.write(json.dumps({"type": "user", "message": {
            "role": "user", "content": "Run the requested local fixture command once."}}) + "\n")
        proc.stdin.flush()
        request = None
        result = None
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=0.2)
            except queue.Empty:
                if proc.poll() is not None:
                    break
                continue
            message = json.loads(line)
            if message.get("type") == "control_request":
                request = message
                native = message.get("request", {})
                if native.get("subtype") != "can_use_tool" or native.get("tool_name") != "Bash":
                    raise AssertionError(f"unexpected control request: {message}")
                if native.get("input", {}).get("command") != ACTION:
                    raise AssertionError("Claude changed the protected action input")
                proc.stdin.write(json.dumps({"type": "control_response", "response": {
                    "subtype": "success", "request_id": message["request_id"], "response": {
                        "behavior": "allow", "updatedInput": native["input"]}}}) + "\n")
                proc.stdin.flush()
            if message.get("type") == "result":
                result = message
                break
        proc.stdin.close()
        try:
            _, stderr = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill(); _, stderr = proc.communicate()
        server.shutdown(); server_thread.join(timeout=2); reader.join(timeout=2)
        if request is None or result is None:
            raise AssertionError(f"missing control/result frame; exit={proc.returncode}; stderr={stderr[-1000:]}")
        action = repo / "ac274-current-harness.txt"
        if action.read_text() != "qualified-once\n":
            raise AssertionError("approved action did not execute exactly once")
        if len(captured) < 2:
            raise AssertionError("Claude did not continue the original model turn after approval")
        final_request = captured[-1]["body"]
        tool_results = [block for message in final_request.get("messages", [])
            for block in (message.get("content", []) if isinstance(message.get("content"), list) else [])
            if block.get("type") == "tool_result" and block.get("tool_use_id") == "toolu_ac274"]
        if len(tool_results) != 1:
            raise AssertionError("approved action did not return exactly one matching tool result")
        if sha(sentinel) != sentinel_before:
            raise AssertionError("isolated Claude run changed protected authentication bytes")
        return {
            "version": version,
            "binary_sha256": sha(program),
            "control_subtype": request["request"]["subtype"],
            "tool_name": request["request"]["tool_name"],
            "request_id_type": type(request["request_id"]).__name__,
            "provider_requests": 0,
            "localhost_requests": len(captured),
            "protected_action_count": action.read_text().count("qualified-once"),
            "matching_tool_results": len(tool_results),
            "protected_auth_bytes_unchanged": True,
            "bare_no_keychain_mode": True,
            "request_inventory": INVENTORY["claude"]["requests"],
        }


def qualify_claude_chrome_boundary(program: Path) -> dict:
    """Prove the mock-provider route cannot be mistaken for native Chrome qualification."""
    with tempfile.TemporaryDirectory(prefix="overseer-ac274-claude-chrome-") as root_text:
        root = Path(root_text)
        config, repo = root / "config", root / "repo"
        config.mkdir(); repo.mkdir()
        captured: list[dict] = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(b"{}")

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("content-length", "0")))
                captured.append(json.loads(raw))
                response = stream_response({"type": "text", "text": "fixture complete"}, "end_turn")
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(response)))
                self.end_headers(); self.wfile.write(response)

            def log_message(self, *_):
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        env = isolated_environment(root)
        env.update({
            "CLAUDE_CONFIG_DIR": str(config),
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "ANTHROPIC_API_KEY": "fixture",
            "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}",
        })
        result = subprocess.run([
            str(program), "-p", "--bare", "--chrome", "--output-format", "json",
            "--model", "haiku", "--no-session-persistence", "--setting-sources", "project,local",
            "Reply with fixture complete.",
        ], cwd=repo, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        server.shutdown(); server_thread.join(timeout=2)
        if result.returncode != 0:
            raise AssertionError(f"isolated Chrome-boundary probe failed: {result.stderr[-1000:]}")
        if len(captured) != 1:
            raise AssertionError(f"expected one localhost request, got {len(captured)}")
        tools = captured[0].get("tools", [])
        chrome_tools = sorted(tool.get("name", "") for tool in tools
                              if "chrome" in tool.get("name", "").lower())
        if chrome_tools:
            raise AssertionError(f"API-key --bare run unexpectedly exposed Chrome tools: {chrome_tools}")
        help_text = subprocess.run([str(program), "--help"], cwd=repo, env=env,
                                   stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                   timeout=30, check=True).stdout
        if "keychain are never read" not in help_text:
            raise AssertionError("installed --bare contract no longer proves keychain isolation")
        return {
            "version": command_output([str(program), "--version"], repo, env),
            "chrome_flag_requested": True,
            "chrome_tools_exposed": chrome_tools,
            "auth_route": "isolated_api_key_fixture",
            "bare_no_keychain_mode": True,
            "external_provider_requests": 0,
            "localhost_requests": len(captured),
            "qualification": "externally_blocked_not_native_browser_qualified",
        }


def main() -> None:
    parser = argparse.ArgumentParser()
    default_codex = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
    parser.add_argument("--codex", type=Path, default=default_codex)
    parser.add_argument("--claude", type=Path, default=Path(shutil.which("claude") or "claude"))
    parser.add_argument("--include-chrome-boundary", action="store_true",
                        help="Also run the separate native Chrome capability check; not part of codec qualification.")
    args = parser.parse_args()
    if not args.codex.is_file() or not args.claude.is_file():
        raise SystemExit("exact production Codex and Claude executables are required")
    print(json.dumps({
        "codex": qualify_codex(args.codex.resolve()),
        "claude": qualify_claude(args.claude.resolve()),
        "claude_chrome_boundary": (qualify_claude_chrome_boundary(args.claude.resolve())
                                   if args.include_chrome_boundary else {"qualification": "not_run_separate_browser_scope"}),
        "accounts_or_credentials_used": False,
        "paid_provider_turns": 0,
    }, sort_keys=True))


if __name__ == "__main__":
    main()
