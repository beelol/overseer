// Normalized run/history messages captured from the real Claude showcase parser and Agent host.
// No rendered HTML is stored. Only temporary absolute fixture prefixes are made deterministic.
const messages = [
  {
    "type": "agentChatData",
    "runId": "r-ac3359c88081",
    "message": {
      "type": "run",
      "run": {
        "attention": null,
        "capabilities": {
          "account_login": "Claude.ai account via claude auth login (CLAUDE_CONFIG_DIR per profile)",
          "approvals": "supported (--permission-prompt-tool stdio)",
          "browser": "Claude in Chrome is installed-capable but site permission, navigation, screenshots and tab isolation remain unqualified",
          "children": "supported (Agent/Task tool_use ids, parent_tool_use_id nesting, system task_* events)",
          "effort": "supported (--effort, per turn)",
          "external_authorization": "unqualified for this exact installed version",
          "file_activity": "supported (Write/Edit tool inputs)",
          "follow_up": "supported (--resume <session>)",
          "images": "supported (stream-json image blocks)",
          "installed_version": "claude-fixture 0.0.0 (synthetic)",
          "interrupt": "supported (control_request interrupt, then SIGINT)",
          "launch": "supported",
          "model": "supported (--model, per turn)",
          "native_pending_requests": "unqualified for this exact installed version",
          "output": "supported",
          "permission_mode": "supported (--permission-mode: acceptEdits, plan, auto, manual)",
          "quota": "unknown (error text classification only)",
          "resume": "supported",
          "transport": "claude -p stream-json (stdin/stdout)",
          "usage": "supported (result usage)",
          "verification": "live-verified on macOS with a claude.ai account (Claude Code 2.1.246): edit, permissions, nested subagents, follow-up, interrupt"
        },
        "created_ms": 1793908177832,
        "effort": null,
        "ended_ms": 1793908178334,
        "exit_reason": "turn completed; exit 0",
        "harness": "claude",
        "harness_version": "claude-fixture 0.0.0 (synthetic)",
        "id": "r-ac3359c88081",
        "model": null,
        "native_id": "fixture-session-1",
        "parent_run_id": null,
        "pending_count": 0,
        "pending_requests": [],
        "process_generation": 1,
        "profile_id": "system-claude",
        "queue": {
          "messages": [],
          "paused": false
        },
        "relation_confidence": null,
        "relation_source": null,
        "status": "completed",
        "task_id": "t-40da2e20b4eb",
        "title": "Refresh sessions once",
        "workspace_id": "w-9955567b02c0"
      },
      "profile": "Claude Fixture \u00b7 fix\u2026@example.test \u00b7 Mac's default login",
      "account": {
        "label": "Claude Fixture \u00b7 fix\u2026@example.test \u00b7 Mac's default login",
        "short": "Claude Fixture \u00b7 fix\u2026@example.test",
        "default": true
      },
      "workspace": {
        "branch": "overseer/refresh-sessions-once",
        "common_dir": "/fixture/native-showcase/web-app/.git",
        "created_ms": 1793908177623,
        "id": "w-9955567b02c0",
        "initial_dirty": {
          "clean": true
        },
        "kind": "worktree",
        "owner_run_id": null,
        "path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once",
        "removed_ms": null,
        "repo_root": "/fixture/native-showcase/web-app"
      },
      "turns": [
        {
          "ended_ms": 1793908178333,
          "id": "u-61fb0de674e4",
          "n": 1,
          "prompt": "Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.",
          "run_id": "r-ac3359c88081",
          "snapshot_id": "s-177bfe9b7a18",
          "started_ms": 1793908178016,
          "status": "completed"
        }
      ],
      "prompt": "Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.",
      "taskId": "t-40da2e20b4eb",
      "archived": false,
      "repo": "/fixture/native-showcase/web-app",
      "trusted": true,
      "active": false,
      "followUpSupported": true,
      "interruptSupported": true,
      "children": [],
      "land": {
        "runId": "r-ac3359c88081",
        "worktree": true,
        "removed": false,
        "active": false,
        "landing": null,
        "text": "",
        "merged": false,
        "conflicts": null,
        "canMerge": true,
        "target": "main",
        "files": 2,
        "github": false,
        "remote": null,
        "why": ""
      }
    }
  },
  {
    "type": "agentChatData",
    "runId": "r-ac3359c88081",
    "message": {
      "type": "history",
      "root": "r-ac3359c88081",
      "events": [
        {
          "event": {
            "confidence": "exact",
            "kind": "task_created",
            "payload": {
              "run": {
                "attention": null,
                "capabilities": {
                  "account_login": "Claude.ai account via claude auth login (CLAUDE_CONFIG_DIR per profile)",
                  "approvals": "supported (--permission-prompt-tool stdio)",
                  "browser": "Claude in Chrome is installed-capable but site permission, navigation, screenshots and tab isolation remain unqualified",
                  "children": "supported (Agent/Task tool_use ids, parent_tool_use_id nesting, system task_* events)",
                  "effort": "supported (--effort, per turn)",
                  "external_authorization": "unqualified for this exact installed version",
                  "file_activity": "supported (Write/Edit tool inputs)",
                  "follow_up": "supported (--resume <session>)",
                  "images": "supported (stream-json image blocks)",
                  "installed_version": "claude-fixture 0.0.0 (synthetic)",
                  "interrupt": "supported (control_request interrupt, then SIGINT)",
                  "launch": "supported",
                  "model": "supported (--model, per turn)",
                  "native_pending_requests": "unqualified for this exact installed version",
                  "output": "supported",
                  "permission_mode": "supported (--permission-mode: acceptEdits, plan, auto, manual)",
                  "quota": "unknown (error text classification only)",
                  "resume": "supported",
                  "transport": "claude -p stream-json (stdin/stdout)",
                  "usage": "supported (result usage)",
                  "verification": "live-verified on macOS with a claude.ai account (Claude Code 2.1.246): edit, permissions, nested subagents, follow-up, interrupt"
                },
                "created_ms": 1793908177832,
                "effort": null,
                "ended_ms": null,
                "exit_reason": null,
                "harness": "claude",
                "harness_version": "claude-fixture 0.0.0 (synthetic)",
                "id": "r-ac3359c88081",
                "model": null,
                "native_id": null,
                "parent_run_id": null,
                "process_generation": 0,
                "profile_id": "system-claude",
                "relation_confidence": null,
                "relation_source": null,
                "status": "queued",
                "task_id": "t-40da2e20b4eb",
                "title": "Refresh sessions once",
                "workspace_id": "w-9955567b02c0"
              },
              "task": {
                "archived_ms": null,
                "created_ms": 1793908177623,
                "fork_commit": "76e031aa97a452e8eff296dc34a08cc3444945e8",
                "fork_provenance": "recorded: worktree branch overseer/refresh-sessions-once created from HEAD at 76e031aa97a452e8eff296dc34a08cc3444945e8",
                "id": "t-40da2e20b4eb",
                "prompt": "Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.",
                "repo_root": "/fixture/native-showcase/web-app",
                "start_snapshot": "s-b55d4f4fa2ec",
                "target_ref": null,
                "title": "Refresh sessions once",
                "workspace_id": "w-9955567b02c0"
              },
              "workspace": {
                "branch": "overseer/refresh-sessions-once",
                "common_dir": "/fixture/native-showcase/web-app/.git",
                "created_ms": 1793908177623,
                "id": "w-9955567b02c0",
                "initial_dirty": {
                  "clean": true
                },
                "kind": "worktree",
                "owner_run_id": null,
                "path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once",
                "removed_ms": null,
                "repo_root": "/fixture/native-showcase/web-app"
              }
            },
            "run_id": "r-ac3359c88081",
            "seq": 6,
            "source": "daemon",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908177861
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "turn_started",
            "payload": {
              "snapshot": "e17b7af95b9bed43243eaebb21e5a3f8a1e077e3",
              "turn": {
                "ended_ms": null,
                "id": "u-61fb0de674e4",
                "n": 1,
                "prompt": "Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.",
                "run_id": "r-ac3359c88081",
                "snapshot_id": "s-177bfe9b7a18",
                "started_ms": 1793908178016,
                "status": "running"
              }
            },
            "run_id": "r-ac3359c88081",
            "seq": 8,
            "source": "daemon",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178016
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "status",
            "payload": {
              "generation": 1,
              "program": "/fixture/overseer-source/fixtures/fake-harness/claude-fixture.js",
              "status": "starting"
            },
            "run_id": "r-ac3359c88081",
            "seq": 9,
            "source": "daemon",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178058
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "mods_applied",
            "payload": {
              "snapshot": {
                "activation": "next_turn",
                "added_bytes": 0,
                "added_bytes_scope": "injected_text_only",
                "applied_fingerprints": [],
                "binding_snapshot": [],
                "children": "unknown",
                "context": {
                  "account_id": null,
                  "harness": "claude",
                  "harness_version": "claude-fixture 0.0.0 (synthetic)",
                  "local_model_selection": false,
                  "model": null,
                  "native_thread_exists": false,
                  "repo_key": "/fixture/native-showcase/web-app/.git",
                  "role": "agent",
                  "run_id": "r-ac3359c88081"
                },
                "context_delivery": null,
                "delivery": "none",
                "digest": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                "native_skill_catalog_bytes": null,
                "outcome": "transport_accepted",
                "outcome_detail": "Existing stdin or supervisor launch accepted the request; model consumption is unverified",
                "outcome_ms": 1793908178058,
                "plan": {
                  "decisions": [],
                  "execution_order": [],
                  "revision": 0,
                  "rules_text": "",
                  "style_text": "",
                  "versions": []
                },
                "plan_fingerprint": "e795ec990249d611256af30d014c868b2c5f0be37647e0526d23e827f024a714",
                "planned_fingerprints": [],
                "run_id": "r-ac3359c88081",
                "text": "",
                "text_redacted": false,
                "transport": "claude",
                "turn_id": "u-61fb0de674e4"
              }
            },
            "run_id": "r-ac3359c88081",
            "seq": 10,
            "source": "daemon",
            "task_id": null,
            "ts": 1793908178058
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "status",
            "payload": {
              "status": "running",
              "why": "harness process started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 11,
            "source": "supervisor",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178126
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "session",
            "payload": {
              "native_id": "fixture-session-1"
            },
            "run_id": "r-ac3359c88081",
            "seq": 12,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "output",
            "payload": {
              "role": "system",
              "text": "session started (model fixture)"
            },
            "run_id": "r-ac3359c88081",
            "seq": 13,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "output",
            "payload": {
              "role": "assistant",
              "text": "I'll start by reading how sign-in works today, then add a refresh coordinator so expired sessions renew once instead of every tab racing."
            },
            "run_id": "r-ac3359c88081",
            "seq": 14,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_read",
              "name": "Read",
              "summary": "{\"file_path\":\"/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/README.md\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 15,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_read",
              "input": {
                "file_path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/README.md"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 16,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_read",
              "input": null,
              "is_error": false,
              "output": "# fixture\n",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 17,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_grep",
              "name": "Grep",
              "summary": "{\"output_mode\":\"files_with_matches\",\"path\":\"/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once\",\"pattern\":\"refreshToken|validateSession\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 18,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_grep",
              "input": {
                "output_mode": "files_with_matches",
                "path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once",
                "pattern": "refreshToken|validateSession"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 19,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178127
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_grep",
              "input": null,
              "is_error": false,
              "output": "README.md\na.txt",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 20,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_glob",
              "name": "Glob",
              "summary": "{\"pattern\":\"src/**/*.ts\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 21,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_glob",
              "input": {
                "pattern": "src/**/*.ts"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 22,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_glob",
              "input": null,
              "is_error": false,
              "output": "No files found",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 23,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "tool-input",
            "kind": "file_activity",
            "payload": {
              "attribution": "reported by the agent harness",
              "kind": "write",
              "paths": [
                "src/auth/session-refresh-coordinator.ts"
              ]
            },
            "run_id": "r-ac3359c88081",
            "seq": 24,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_write",
              "name": "Write",
              "summary": "{\"content\":\"export class SessionRefreshCoordinator {\\n  private inflight?: Promise<string>;\\n\\n  refresh(fetchToken: () => Promise<string>): Promise<string> {\\n    this.inflight ??= fetchToken().finally(() => { this.inflight = undefined; });\\n    return this.inflight;\\n  }\\n}\\n\",\"file_path\":\"/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/src/auth/session-refresh-coordinator.ts\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 25,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_write",
              "input": {
                "content": "export class SessionRefreshCoordinator {\n  private inflight?: Promise<string>;\n\n  refresh(fetchToken: () => Promise<string>): Promise<string> {\n    this.inflight ??= fetchToken().finally(() => { this.inflight = undefined; });\n    return this.inflight;\n  }\n}\n",
                "file_path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/src/auth/session-refresh-coordinator.ts"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 26,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178198
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_write",
              "input": null,
              "is_error": false,
              "output": "File created successfully at: /fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/src/auth/session-refresh-coordinator.ts",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 27,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "tool-input",
            "kind": "file_activity",
            "payload": {
              "attribution": "reported by the agent harness",
              "kind": "edit",
              "paths": [
                "README.md"
              ]
            },
            "run_id": "r-ac3359c88081",
            "seq": 28,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_edit",
              "name": "Edit",
              "summary": "{\"file_path\":\"/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/README.md\",\"new_string\":\"## Sessions\",\"old_string\":\"# fixture\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 29,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_edit",
              "input": {
                "file_path": "/fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/README.md",
                "new_string": "## Sessions",
                "old_string": "# fixture"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 30,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_edit",
              "input": null,
              "is_error": false,
              "output": "The file /fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/README.md has been updated.",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 31,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool",
            "payload": {
              "id": "toolu_bash",
              "name": "Bash",
              "summary": "{\"command\":\"npm test -- --grep \\\"session refresh\\\"\",\"description\":\"Run the session refresh tests\"}"
            },
            "run_id": "r-ac3359c88081",
            "seq": 32,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_bash",
              "input": {
                "command": "npm test -- --grep \"session refresh\"",
                "description": "Run the session refresh tests"
              },
              "is_error": false,
              "output": null,
              "status": "started"
            },
            "run_id": "r-ac3359c88081",
            "seq": 33,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178268
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "tool_result",
            "payload": {
              "id": "toolu_bash",
              "input": null,
              "is_error": false,
              "output": "\n  SessionRefreshCoordinator\n    \u2713 shares one refresh between callers (4 ms)\n    \u2713 clears the in-flight promise after it settles (1 ms)\n\n  2 passing (12 ms)\n",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 34,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178333
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "output",
            "payload": {
              "role": "assistant",
              "text": "## Done: sessions refresh once\n\nExpired sessions now go through a single `SessionRefreshCoordinator`, so parallel requests share one refresh instead of each calling the token endpoint.\n\n- **New:** `src/auth/session-refresh-coordinator.ts`\n- **Docs:** added a *Sessions* section to `README.md`\n- **Tests:** 2 passing\n\n| Case | Before | After |\n| --- | --- | --- |\n| 3 tabs expire together | 3 refresh calls | 1 refresh call |\n| Refresh fails | stuck spinner | error surfaces once |\n\n```ts\nconst token = await coordinator.refresh(() => api.refreshToken());\n```\n\nFull path for reference: /fixture/native-showcase/overseer-home/worktrees/web-app-3811a929/refresh-sessions-once/src/auth/session-refresh-coordinator.ts \u2014 see the [refresh token spec](https://datatracker.ietf.org/doc/html/rfc6749#section-6)."
            },
            "run_id": "r-ac3359c88081",
            "seq": 35,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178333
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "usage",
            "payload": {
              "num_turns": 1,
              "total_cost_usd": 0.0412,
              "usage": {
                "cache_read_input_tokens": 9321,
                "input_tokens": 18423,
                "output_tokens": 1204
              }
            },
            "run_id": "r-ac3359c88081",
            "seq": 36,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178333
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "turn_done",
            "payload": {
              "ok": true,
              "summary": "Sessions refresh once."
            },
            "run_id": "r-ac3359c88081",
            "seq": 37,
            "source": "harness",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178333
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "status",
            "payload": {
              "reason": "turn completed; exit 0",
              "status": "completed"
            },
            "run_id": "r-ac3359c88081",
            "seq": 38,
            "source": "daemon",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908178334
          },
          "label": "claude"
        },
        {
          "event": {
            "confidence": "exact",
            "kind": "conflict",
            "payload": {
              "id": "c-b4b0c5c9434b",
              "kind": "same_file",
              "needs_decision": false,
              "paths": [
                "README.md",
                "src/auth/session-refresh-coordinator.ts"
              ],
              "run_a": "r-3566c8bffa63",
              "run_b": "r-ac3359c88081",
              "state": "open",
              "target": null,
              "title_a": "Add a changelog entry",
              "title_b": "Refresh sessions once"
            },
            "run_id": "r-ac3359c88081",
            "seq": 101,
            "source": "daemon",
            "task_id": "t-40da2e20b4eb",
            "ts": 1793908180426
          },
          "label": "claude"
        }
      ],
      "truncated": false
    }
  }
];
const provenance = {
  "capture_sha256": "7ca57437d0ad828d812b95d1500d8bc4bb5c05917dfb05c19ddc102b51677d6f",
  "capture": "presentation-host-messages.json from isolated native audit migration attempt1",
  "producer": "fixtures/fake-harness/claude-fixture.js showcase -> daemon normalized events -> Agent agentChatData host messages",
  "normalization": {
    "/private/tmp/ovs-ui-LB4aOu": "/fixture/native-showcase",
    "/private/tmp/overseer-presentation-migration.q14rka4y": "/fixture/overseer-source"
  },
  "native_verification_retained": "scenario-chat real showcase parser/host and original renderer assertions remain until replacement qualifies",
  "mapped": [
    "T01",
    "T02",
    "T03",
    "T04",
    "T05",
    "T06",
    "T07"
  ],
  "deferred": [
    "T08",
    "T09",
    "T10",
    "T11",
    "T12",
    "T13"
  ]
};
function showcase() { return structuredClone(messages); }
const migrationMap = {
  "version": 1,
  "scope": "T01-T07",
  "browserQualification": {
    "head": "bd1c4cf27577d686572f8382a9451a1773115257",
    "contexts": 12,
    "negativeGuards": 7,
    "elapsedMs": 1736
  },
  "nativeCoverage": {
    "chat": {
      "originalCheckCalls": 9,
      "retainedNativePredicateCalls": 9,
      "themeWidthScreenshotsBefore": 6,
      "themeWidthScreenshotsAfter": 1,
      "streamFrameSamples": 240,
      "streamAndAppendThresholds": "unchanged"
    },
    "narrow": {
      "originalCheckCalls": 5,
      "retainedNativePredicateCalls": 5,
      "sashDragsBefore": 6,
      "sashDragsAfter": 3,
      "actualWidths": [
        640,
        480,
        360
      ],
      "nativeThemePropagation": [
        "Overseer Dark",
        "Overseer Light"
      ],
      "presentationSamplesBefore": 6,
      "presentationSamplesAfter": 1,
      "screenshotsBefore": 6,
      "screenshotsAfter": 2
    }
  },
  "entries": [
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "your prompt is a bubble on the right; the agent reply is plain text in a centered column of about 720 px",
      "nativeCheck": "your prompt is a bubble on the right; the agent reply is plain text in a centered column of about 720 px",
      "predicateSha256": "7194d9510d7b1f52b43398382486c75de56a3e38f1b3961a022831123fd7af87",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "the reply renders as Markdown: heading, list, table, highlighted code with its language, link with its URL, long path shortened with the full path as tooltip",
      "nativeCheck": "the reply renders as Markdown: heading, list, table, highlighted code with its language, link with its URL, long path shortened with the full path as tooltip",
      "predicateSha256": "a282364971a86d295639a8da384233595bcf895403ead86e57422363d23d18bb",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "consecutive tool calls fold into one line; edits are chips; the turn ends with a quiet footer; the composer stays pinned",
      "nativeCheck": "consecutive tool calls fold into one line; edits are chips; the turn ends with a quiet footer; the composer stays pinned",
      "predicateSha256": "90f9aafab4278d36fac4027e272abce602a8af2f4760bf6793004e702114e236",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "expanded tool rows read like \"Read README.md\", \"Ran npm test …\" (no raw JSON)",
      "nativeCheck": "expanded tool rows read like \"Read README.md\", \"Ran npm test …\" (no raw JSON)",
      "predicateSha256": "f6ac941287123ebe11463e60599317dc175fe896c860a96007992266960a606e",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "scrolled up, Jump to latest appears and returns to the newest message",
      "nativeCheck": "scrolled up, Jump to latest appears and returns to the newest message",
      "predicateSha256": "92737d6d82d509c7f1995ac6b8e8af0ca068bc488c003117a658efaaa077ce62",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "while a run streams, earlier content does not shift",
      "nativeCheck": "while a run streams, earlier content does not shift",
      "predicateSha256": "a2c4f79a0b475c0fff5b9f1634b515bb68edbae608c00dc04027d9644700e44a",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "a 2,000-event conversation scrolls with p95 frame time under 16 ms (frame work p95 < 16 ms, no dropped frames at the display refresh rate)",
      "nativeCheck": "a 2,000-event conversation scrolls with p95 frame time under 16 ms (frame work p95 < 16 ms, no dropped frames at the display refresh rate)",
      "predicateSha256": "0f3c31db9b070585ee16a921f42dc03202d2e942e99f154f825f8090aff9fea7",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "appending a new event takes under 100 ms",
      "nativeCheck": "appending a new event takes under 100 ms",
      "predicateSha256": "76085b19ee49542844d229fa93a08ab8194f17d58598c98cd72e7db388859b19",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-chat.js",
      "oldCheck": "optional native Agent Chat preserves the primary draft across both agents",
      "nativeCheck": "optional native Agent Chat preserves the primary draft across both agents",
      "predicateSha256": "8632517b30763b6e455d1a49d499c3cf67ca22effc8de2adab96dfe278f294ad",
      "nativeCalls": 1,
      "coverage": "Native once per actual showcase/stream; every original predicate retained. T01-T04 presentation cells also run in 6 browser theme/width contexts; T05 browser scroll plus native Jump retained."
    },
    {
      "source": "test/ui/scenario-narrow-chat.js",
      "oldCheck": "the chat measured about 640, 480 and 360 px wide (360 is the floor)",
      "nativeCheck": "the chat measured about 640, 480 and 360 px wide (360 is the floor)",
      "predicateSha256": "1d8ddb5622e54a730ff92fa0984380fb79d480007398b8c4491f5649ee6658d6",
      "nativeCalls": 1,
      "coverage": "Native first actual host frame retains this exact predicate. Native width predicate separately covers all3real sash targets. T06-T07 full presentation predicates run in6browsercells."
    },
    {
      "source": "test/ui/scenario-narrow-chat.js",
      "oldCheck": "nothing in the chat overflows sideways at any width, in both themes",
      "nativeCheck": "native first case: nothing in the chat overflows sideways (full matrix: browser T06)",
      "predicateSha256": "5134dff50b40911e8cacb8019c009f9a39659b0841bab3d1e1c63408717664c4",
      "nativeCalls": 1,
      "coverage": "Native first actual host frame retains this exact predicate. Native width predicate separately covers all3real sash targets. T06-T07 full presentation predicates run in6browsercells."
    },
    {
      "source": "test/ui/scenario-narrow-chat.js",
      "oldCheck": "no text run over 80 characters outside code",
      "nativeCheck": "native first case: no text run over 80 characters outside code",
      "predicateSha256": "efd59d9b8d8882b6aaa5a5830b6df249830de1320f402fce8dbec60afc499a7a",
      "nativeCalls": 1,
      "coverage": "Native first actual host frame retains this exact predicate. Native width predicate separately covers all3real sash targets. T06-T07 full presentation predicates run in6browsercells."
    },
    {
      "source": "test/ui/scenario-narrow-chat.js",
      "oldCheck": "the header keeps the agent's name fully readable",
      "nativeCheck": "native first case: the header keeps the agent's name fully readable",
      "predicateSha256": "2ca289756ee33fc66f7e72ea970e0e6935bab6d617134e0c73208ca65e58500e",
      "nativeCalls": 1,
      "coverage": "Native first actual host frame retains this exact predicate. Native width predicate separately covers all3real sash targets. T06-T07 full presentation predicates run in6browsercells."
    },
    {
      "source": "test/ui/scenario-narrow-chat.js",
      "oldCheck": "tool steps stay folded; code blocks scroll sideways inside themselves; the composer fits",
      "nativeCheck": "native first case: tool steps stay folded; code blocks scroll sideways inside themselves; the composer fits",
      "predicateSha256": "9459982955f2b05b397de47bf997a497a620ff0a5017e95b70715e155d8091d2",
      "nativeCalls": 1,
      "coverage": "Native first actual host frame retains this exact predicate. Native width predicate separately covers all3real sash targets. T06-T07 full presentation predicates run in6browsercells."
    }
  ],
  "unqualifiedNextBatch": [
    "T08",
    "T09",
    "T10",
    "T11",
    "T12",
    "T13"
  ],
  "unchangedNativeFiles": [
    "scenario-endings.js",
    "scenario-conversation.js"
  ]
};
module.exports = { showcase, provenance, migrationMap };
