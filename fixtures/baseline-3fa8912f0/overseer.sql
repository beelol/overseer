PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
INSERT INTO meta VALUES('mods_revision','0');
INSERT INTO meta VALUES('schema_version','27');
INSERT INTO meta VALUES('auto_learning_split_migrated','1');
INSERT INTO meta VALUES('overseer.reports_since_ms','1795928878185');
INSERT INTO meta VALUES('auto_mode_enabled','1');
INSERT INTO meta VALUES('continuity.settings','{"enabled":true,"providerOrder":["openai","anthropic"],"excludedProfiles":[],"localFallbackEnabled":true,"allowedLocalModels":null,"allowModelDownloads":false,"allowOllamaInstall":false,"prefetch":true,"ramCeilingPercent":40,"ramHeadroomGiB":null,"contextTarget":65536,"contextFloor":16384,"preferredModels":["qwen3:8b"],"allowUnverifiedModels":false,"localHarness":"opencode","retryCapSeconds":120,"retryForHours":12,"stallSeconds":60,"probes":true,"ollamaIdleMinutes":30,"registry":""}');
INSERT INTO meta VALUES('audio.reactor.enabled','1');
INSERT INTO meta VALUES('audio.track','reactor');
INSERT INTO meta VALUES('audio.system_voice','');
INSERT INTO meta VALUES('notices.kinds','["permission","finished"]');
INSERT INTO meta VALUES('agents.max_active','3');
INSERT INTO meta VALUES('client.presentation.v1','{"pins":["r-20105b54c568"]}');
CREATE TABLE mod_versions(fingerprint TEXT PRIMARY KEY, mod_id TEXT NOT NULL, content TEXT NOT NULL, retiring_ms INTEGER, cleanup_ms INTEGER, remove_receipt TEXT, install_generation TEXT);
CREATE TABLE mod_previews(id TEXT PRIMARY KEY, content TEXT NOT NULL, result TEXT, operation TEXT, install_generation TEXT, removal_receipt TEXT);
CREATE TABLE mod_bindings(id TEXT PRIMARY KEY, content TEXT NOT NULL);
CREATE TABLE mod_governed_receipts(
              proposal_id TEXT PRIMARY KEY REFERENCES overseer_proposals(id), result TEXT NOT NULL, created_ms INTEGER NOT NULL);
CREATE TABLE turn_mods(turn_id TEXT PRIMARY KEY REFERENCES turns(id), run_id TEXT NOT NULL, content TEXT NOT NULL);
INSERT INTO turn_mods VALUES('u-fd1b3d05854c','r-20105b54c568','{"activation":"next_turn","added_bytes":0,"added_bytes_scope":"injected_text_only","applied_fingerprints":[],"artifact_generations":{},"binding_snapshot":[{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","id":"builtin-claude-settings-all-agents","locked":false,"mod_id":"claude-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","id":"builtin-codex-settings-all-agents","locked":false,"mod_id":"codex-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","id":"builtin-opencode-settings-all-agents","locked":false,"mod_id":"opencode-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"}],"children":"unknown","context":{"account_id":null,"harness":"claude","harness_version":"claude-fixture 0.0.0 (synthetic)","local_model_selection":false,"model":null,"native_thread_exists":false,"repo_key":"/OVERSEER_BASELINE_REPO/.git","role":"agent","run_id":"r-20105b54c568"},"context_delivery":null,"delivery":"none","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","native_skill_catalog_bytes":null,"outcome":"transport_accepted","outcome_detail":"Existing stdin or supervisor launch accepted the request; model consumption is unverified","outcome_ms":1795928880193,"plan":{"decisions":[{"activation":"next_turn","binding_id":"builtin-claude-settings-all-agents","children":"unknown","delivery":"user_settings","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"The harness''s own settings load in place, as in the plain CLI; Overseer never copies or writes them","required":false,"status":"selected"},{"activation":"next_turn","binding_id":"builtin-claude-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-codex-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This built-in mod is for Codex agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-codex-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This built-in mod is for OpenCode agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"}],"execution_order":[],"revision":0,"rules_text":"","style_text":"","user_settings":{"applied":true,"binding_id":"builtin-claude-settings-all-agents","enabled":true,"harness":"claude","mod_id":"claude-settings","name":"Claude Code settings","off_route":null,"reason":"The harness''s own settings load in place, as in the plain CLI; Overseer never copies or writes them"},"versions":[]},"plan_fingerprint":"0776db5a5843f8b0b39e5ac3b958347896800ba36cbebedfd649382f1b29e32d","planned_fingerprints":[],"run_id":"r-20105b54c568","text":"","transport":"claude","turn_id":"u-fd1b3d05854c"}');
INSERT INTO turn_mods VALUES('u-af94e73d73b8','r-b89ced4fae0f','{"activation":"next_turn","added_bytes":0,"added_bytes_scope":"injected_text_only","applied_fingerprints":[],"artifact_generations":{},"binding_snapshot":[{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","id":"builtin-claude-settings-all-agents","locked":false,"mod_id":"claude-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","id":"builtin-codex-settings-all-agents","locked":false,"mod_id":"codex-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","id":"builtin-opencode-settings-all-agents","locked":false,"mod_id":"opencode-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"}],"children":"unknown","context":{"account_id":null,"harness":"generic","harness_version":null,"local_model_selection":false,"model":null,"native_thread_exists":false,"repo_key":"/OVERSEER_BASELINE_REPO/.git","role":"agent","run_id":"r-b89ced4fae0f"},"context_delivery":null,"delivery":"none","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","native_skill_catalog_bytes":null,"outcome":"transport_accepted","outcome_detail":"Existing stdin or supervisor launch accepted the request; model consumption is unverified","outcome_ms":1795928881855,"plan":{"decisions":[{"activation":"next_turn","binding_id":"builtin-claude-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This built-in mod is for Claude Code agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-claude-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-codex-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This built-in mod is for Codex agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-codex-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This built-in mod is for OpenCode agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"}],"execution_order":[],"revision":0,"rules_text":"","style_text":"","versions":[]},"plan_fingerprint":"34a348947109aeaa084a2e8ce05363b65caa99c0e49207a5921132522589a51c","planned_fingerprints":[],"run_id":"r-b89ced4fae0f","text":"","transport":"generic","turn_id":"u-af94e73d73b8"}');
CREATE TABLE mod_experiments(id TEXT PRIMARY KEY, content TEXT NOT NULL);
CREATE TABLE workspaces(
              id TEXT PRIMARY KEY, path TEXT NOT NULL, repo_root TEXT NOT NULL, common_dir TEXT NOT NULL,
              kind TEXT NOT NULL, branch TEXT, owner_run_id TEXT, initial_dirty TEXT, created_ms INTEGER NOT NULL,
              removed_ms INTEGER);
INSERT INTO workspaces VALUES('w-116b6f3f58ed','/OVERSEER_BASELINE_REPO','/OVERSEER_BASELINE_REPO','/OVERSEER_BASELINE_REPO/.git','current','main',NULL,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unsaved_drafts":null,"unstaged":[],"untracked":[]}',1795928878627,NULL);
INSERT INTO workspaces VALUES('w-0dc69efd256e','/OVERSEER_BASELINE_REPO','/OVERSEER_BASELINE_REPO','/OVERSEER_BASELINE_REPO/.git','current','main',NULL,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unsaved_drafts":null,"unstaged":[],"untracked":[]}',1795928881083,NULL);
CREATE TABLE tasks(
              id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL, repo_root TEXT NOT NULL, target_ref TEXT,
              workspace_id TEXT NOT NULL REFERENCES workspaces(id), start_snapshot TEXT, fork_commit TEXT,
              fork_provenance TEXT, created_ms INTEGER NOT NULL, archived_ms INTEGER);
INSERT INTO tasks VALUES('t-7be4928bc24a','Baseline agent','say hi','/OVERSEER_BASELINE_REPO',NULL,'w-116b6f3f58ed','s-4dd5e5aab94f','d6221232e79780766a200fb5b23f279b4e8839f3','detected candidate: merge-base of main and HEAD (d6221232e79780766a200fb5b23f279b4e8839f3); not recorded when the branch was created',1795928878627,NULL);
INSERT INTO tasks VALUES('t-0c708e9f78f1','/bin/echo hello','','/OVERSEER_BASELINE_REPO',NULL,'w-0dc69efd256e','s-c8eb9730a375','d6221232e79780766a200fb5b23f279b4e8839f3','detected candidate: merge-base of main and HEAD (d6221232e79780766a200fb5b23f279b4e8839f3); not recorded when the branch was created',1795928881083,1795928882189);
CREATE TABLE runs(
              id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), parent_run_id TEXT REFERENCES runs(id),
              harness TEXT NOT NULL, harness_version TEXT, profile_id TEXT, model TEXT, effort TEXT, workspace_id TEXT NOT NULL,
              native_id TEXT, status TEXT NOT NULL, exit_reason TEXT, created_ms INTEGER NOT NULL, ended_ms INTEGER,
              title TEXT NOT NULL, relation_source TEXT, relation_confidence TEXT, capabilities TEXT,
              process_generation INTEGER NOT NULL DEFAULT 0, run_dir TEXT, segment INTEGER NOT NULL DEFAULT 0,
              seg_offset INTEGER NOT NULL DEFAULT 0, attention TEXT, launch TEXT, pending_parent_native TEXT);
INSERT INTO runs VALUES('r-20105b54c568','t-7be4928bc24a',NULL,'claude','claude-fixture 0.0.0 (synthetic)','system-claude',NULL,NULL,'w-116b6f3f58ed','fixture-session-1','completed','turn completed; exit 0',1795928879338,1795928880581,'Baseline agent',NULL,NULL,'{"account_login":"Claude.ai account via claude auth login (CLAUDE_CONFIG_DIR per profile)","approvals":"supported (--permission-prompt-tool stdio)","browser":"Claude in Chrome is installed-capable but site permission, navigation, screenshots and tab isolation remain unqualified","children":"supported (Agent/Task tool_use ids, parent_tool_use_id nesting, system task_* events)","effort":"supported (--effort, per turn)","external_authorization":"unqualified for this exact installed version","file_activity":"supported (Write/Edit tool inputs)","follow_up":"supported (--resume <session>)","images":"supported (stream-json image blocks)","installed_version":"claude-fixture 0.0.0 (synthetic)","interrupt":"supported (control_request interrupt, then SIGINT)","launch":"supported","model":"supported (--model, per turn)","native_pending_requests":"unqualified for this exact installed version","output":"supported","permission_mode":"supported (--permission-mode: acceptEdits, plan, auto, manual)","quota":"unknown (error text classification only)","resume":"supported","steer":"unsupported (this Claude Code version is not checked for messages mid-turn): queued for after the turn","transport":"claude -p stream-json (stdin/stdout)","usage":"supported (result usage)","verification":"live-verified on macOS with a claude.ai account (Claude Code 2.1.246): edit, permissions, nested subagents, follow-up, interrupt"}',1,'/OVERSEER_BASELINE_HOME/runs/r-20105b54c568/p1',0,755,NULL,'{"app":{"approval":"on-request","auto_selected":null,"cwd":"/OVERSEER_BASELINE_REPO","effort":null,"expected_account_generation":null,"model":null,"native_skills":null,"prompt":"say hi","required_tools":[],"resume":null,"sandbox":"workspace-write"},"args":["-p","--output-format","stream-json","--input-format","stream-json","--verbose","--permission-prompt-tool","stdio","--permission-mode","auto"],"env_keys":["FIXTURE_MODE","GH_PROMPT_DISABLED","GIT_EDITOR","GIT_PAGER","GIT_TERMINAL_PROMPT","HOME","LOGNAME","NO_COLOR","PAGER","PATH","SHELL","TERM","TMPDIR","USER"],"generic":{"approval":"on-request","args":null,"audit_read_only":false,"auto_allowed_profiles":null,"auto_parent_budget_ms":0,"auto_routing":false,"extra_args":null,"mod_experiment":null,"opts":{"effort":null,"mode":null},"program":null,"required_tools":[],"resume_first_turn":false,"sandbox":"workspace-write","serial_audit_director":false,"swarm_native_director":false,"swarm_worker":false},"native_protocol":{"protocol":"claude-bool","qualification":"legacy"},"program":"/OVERSEER_BASELINE_SOURCE/fixtures/fake-harness/claude-fixture.js"}',NULL);
INSERT INTO runs VALUES('r-b89ced4fae0f','t-0c708e9f78f1',NULL,'generic',NULL,NULL,NULL,NULL,'w-0dc69efd256e',NULL,'completed','exit 0',1795928881464,1795928882118,'/bin/echo hello',NULL,NULL,'{"account_login":"not applicable","approvals":"unknown","children":"unknown","effort":"not applicable","file_activity":"unknown (filesystem only)","follow_up":"supported (writes a line to stdin)","images":"not applicable","interrupt":"supported (SIGINT)","launch":"supported","model":"not applicable","output":"supported (raw lines)","permission_mode":"not applicable","quota":"unknown","resume":"unsupported","steer":"unsupported (this agent can''t take messages mid-turn): queued for after the turn","transport":"generic process (stdin/stdout)","usage":"unknown","verification":"protocol tests with fixture executables"}',1,'/OVERSEER_BASELINE_HOME/runs/r-b89ced4fae0f/p1',0,40,NULL,'{"app":{"approval":"on-request","auto_selected":null,"cwd":"/OVERSEER_BASELINE_REPO","effort":null,"expected_account_generation":null,"model":null,"native_skills":null,"prompt":"","required_tools":[],"resume":null,"sandbox":"workspace-write"},"args":["hello"],"env_keys":["FIXTURE_MODE","GH_PROMPT_DISABLED","GIT_EDITOR","GIT_PAGER","GIT_TERMINAL_PROMPT","HOME","LOGNAME","NO_COLOR","PAGER","PATH","SHELL","TERM","TMPDIR","USER"],"generic":{"approval":"on-request","args":["hello"],"audit_read_only":false,"auto_allowed_profiles":null,"auto_parent_budget_ms":0,"auto_routing":false,"extra_args":null,"mod_experiment":null,"opts":{"effort":null,"mode":null},"program":"/bin/echo","required_tools":[],"resume_first_turn":false,"sandbox":"workspace-write","serial_audit_director":false,"swarm_native_director":false,"swarm_worker":false},"native_protocol":null,"program":"/bin/echo"}',NULL);
CREATE TABLE turns(
              id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), n INTEGER NOT NULL, prompt TEXT NOT NULL,
              snapshot_id TEXT, started_ms INTEGER NOT NULL, ended_ms INTEGER, status TEXT NOT NULL);
INSERT INTO turns VALUES('u-fd1b3d05854c','r-20105b54c568',1,'say hi','s-d884b985234b',1795928879766,1795928880453,'completed');
INSERT INTO turns VALUES('u-af94e73d73b8','r-b89ced4fae0f',1,'','s-8b8e3fe59560',1795928881846,1795928882118,'completed');
CREATE TABLE snapshots(
              id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, head TEXT, index_tree TEXT NOT NULL,
              worktree_tree TEXT NOT NULL, commit_sha TEXT NOT NULL, index_commit TEXT, created_ms INTEGER NOT NULL, dirty TEXT);
INSERT INTO snapshots VALUES('s-4dd5e5aab94f','w-116b6f3f58ed','task-start','d6221232e79780766a200fb5b23f279b4e8839f3','efb3e5b2223d0e92170f1821f02225f1c2b01d09','efb3e5b2223d0e92170f1821f02225f1c2b01d09','dd37f64a3999c6ae203f6a88e2e1286b8b7bcfc0','8107d467600fe865e68e29ac87e91744fb37df9c',1795928878978,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unstaged":[],"untracked":[]}');
INSERT INTO snapshots VALUES('s-d884b985234b','w-116b6f3f58ed','run-start','d6221232e79780766a200fb5b23f279b4e8839f3','efb3e5b2223d0e92170f1821f02225f1c2b01d09','efb3e5b2223d0e92170f1821f02225f1c2b01d09','7be1bf9480851c868b957495b6c242fd7154d1ef','6a007f83664de789510589a75ceb21fc50aaff5b',1795928879765,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unstaged":[],"untracked":[]}');
INSERT INTO snapshots VALUES('s-c8eb9730a375','w-0dc69efd256e','task-start','d6221232e79780766a200fb5b23f279b4e8839f3','efb3e5b2223d0e92170f1821f02225f1c2b01d09','efb3e5b2223d0e92170f1821f02225f1c2b01d09','2d671dd34cc2393222c4cdfb92d5881a201374f9','7ac15966a3884f9a924441703cd120bb7d30344c',1795928881464,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unstaged":[],"untracked":[]}');
INSERT INTO snapshots VALUES('s-8b8e3fe59560','w-0dc69efd256e','run-start','d6221232e79780766a200fb5b23f279b4e8839f3','efb3e5b2223d0e92170f1821f02225f1c2b01d09','efb3e5b2223d0e92170f1821f02225f1c2b01d09','0c67c718a4c4e55c5384f02e55950f384997476d','616661d63cf128b0cd0adc88935f825cb469a37a',1795928881846,'{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unstaged":[],"untracked":[]}');
CREATE TABLE profiles(
              id TEXT PRIMARY KEY, name TEXT NOT NULL, harness TEXT NOT NULL, home TEXT, is_system INTEGER NOT NULL,
              created_ms INTEGER NOT NULL);
INSERT INTO profiles VALUES('system-codex','codex (existing login)','codex',NULL,1,1795928878168);
INSERT INTO profiles VALUES('system-claude','claude (existing login)','claude',NULL,1,1795928878168);
INSERT INTO profiles VALUES('system-opencode','opencode (existing login)','opencode',NULL,1,1795928878168);
CREATE TABLE account_shown(
              profile_id TEXT PRIMARY KEY, email TEXT, plan TEXT, observed_ms INTEGER NOT NULL);
CREATE TABLE events(
              seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, task_id TEXT, run_id TEXT, kind TEXT NOT NULL,
              source TEXT NOT NULL, confidence TEXT NOT NULL, payload TEXT NOT NULL);
INSERT INTO events VALUES(1,1795928878176,NULL,NULL,'daemon_started','daemon','exact','{"pid":38881,"reconcile":[]}');
INSERT INTO events VALUES(2,1795928878181,NULL,NULL,'connection','daemon','exact','{"first":true,"previous":null,"status":{"acts_offline":false,"baseline":null,"changed_ms":1795928878181,"checked_ms":1795928878181,"probed_ms":null,"probes":false,"providers":{"anthropic":{"reachable":null,"reason":"not checked","source":"unknown"},"openai":{"reachable":null,"reason":"not checked","source":"unknown"}},"reason":"connected","since_ms":1795928878181,"state":"online","system":{"detail":"SystemConfiguration reachability: IPv4 reachable (flags 0x00000003), IPv6 reachable (flags 0x00000003)","state":"connected"},"unreachable":[]}}');
INSERT INTO events VALUES(3,1795928878288,NULL,NULL,'continuity_settings','user','exact','{"settings":{"allowModelDownloads":false,"allowOllamaInstall":false,"allowUnverifiedModels":false,"allowedLocalModels":null,"contextFloor":16384,"contextTarget":65536,"enabled":true,"excludedProfiles":[],"localFallbackEnabled":true,"localHarness":"opencode","ollamaIdleMinutes":30,"preferredModels":["qwen3:8b"],"prefetch":true,"probes":true,"providerOrder":["openai","anthropic"],"ramCeilingPercent":40,"ramHeadroomGiB":null,"registry":"","retryCapSeconds":120,"retryForHours":12,"stallSeconds":60}}');
INSERT INTO events VALUES(4,1795928878293,NULL,NULL,'account_groups','user','exact','{"action":"added","detail":{"id":"g-644c7823"},"groups":[{"accounts":["system-claude","system-codex","system-opencode"],"accounts_off":[],"deletable":false,"enabled":true,"id":"personal","name":"Personal","notice":null,"overseer_use":true,"overseer_use_accounts":[]},{"accounts":[],"accounts_off":[],"deletable":true,"enabled":true,"id":"g-644c7823","name":"Work","notice":null,"overseer_use":true,"overseer_use_accounts":[]}],"new_tasks":"start_group","new_tasks_asked":false}');
INSERT INTO events VALUES(5,1795928879393,'t-7be4928bc24a','r-20105b54c568','task_created','daemon','exact','{"run":{"attention":null,"capabilities":{"account_login":"Claude.ai account via claude auth login (CLAUDE_CONFIG_DIR per profile)","approvals":"supported (--permission-prompt-tool stdio)","browser":"Claude in Chrome is installed-capable but site permission, navigation, screenshots and tab isolation remain unqualified","children":"supported (Agent/Task tool_use ids, parent_tool_use_id nesting, system task_* events)","effort":"supported (--effort, per turn)","external_authorization":"unqualified for this exact installed version","file_activity":"supported (Write/Edit tool inputs)","follow_up":"supported (--resume <session>)","images":"supported (stream-json image blocks)","installed_version":"claude-fixture 0.0.0 (synthetic)","interrupt":"supported (control_request interrupt, then SIGINT)","launch":"supported","model":"supported (--model, per turn)","native_pending_requests":"unqualified for this exact installed version","output":"supported","permission_mode":"supported (--permission-mode: acceptEdits, plan, auto, manual)","quota":"unknown (error text classification only)","resume":"supported","steer":"unsupported (this Claude Code version is not checked for messages mid-turn): queued for after the turn","transport":"claude -p stream-json (stdin/stdout)","usage":"supported (result usage)","verification":"live-verified on macOS with a claude.ai account (Claude Code 2.1.246): edit, permissions, nested subagents, follow-up, interrupt"},"created_ms":1795928879338,"effort":null,"ended_ms":null,"exit_reason":null,"harness":"claude","harness_version":"claude-fixture 0.0.0 (synthetic)","id":"r-20105b54c568","model":null,"native_id":null,"parent_run_id":null,"process_generation":0,"profile_id":"system-claude","relation_confidence":null,"relation_source":null,"status":"queued","task_id":"t-7be4928bc24a","title":"Baseline agent","workspace_id":"w-116b6f3f58ed"},"task":{"archived_ms":null,"created_ms":1795928878627,"fork_commit":"d6221232e79780766a200fb5b23f279b4e8839f3","fork_provenance":"detected candidate: merge-base of main and HEAD (d6221232e79780766a200fb5b23f279b4e8839f3); not recorded when the branch was created","id":"t-7be4928bc24a","prompt":"say hi","repo_root":"/OVERSEER_BASELINE_REPO","start_snapshot":"s-4dd5e5aab94f","target_ref":null,"title":"Baseline agent","workspace_id":"w-116b6f3f58ed"},"workspace":{"branch":"main","common_dir":"/OVERSEER_BASELINE_REPO/.git","created_ms":1795928878627,"id":"w-116b6f3f58ed","initial_dirty":{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unsaved_drafts":null,"unstaged":[],"untracked":[]},"kind":"current","owner_run_id":null,"path":"/OVERSEER_BASELINE_REPO","removed_ms":null,"repo_root":"/OVERSEER_BASELINE_REPO"}}');
INSERT INTO events VALUES(6,1795928879397,NULL,NULL,'overseer_message','daemon','exact','{"message":{"card":{"agent":"r-20105b54c568","by":"owner","harness":"claude","kind":"started","prompt":"say hi","repo":"/OVERSEER_BASELINE_REPO","title":"Baseline agent"},"id":"m-96b7954a5928","seq":1,"source":"card","surface":null,"text":"Started Baseline agent (claude) in repo","ts":1795928879397},"session":"os-c11803cca55a","turn":null}');
INSERT INTO events VALUES(7,1795928879767,'t-7be4928bc24a','r-20105b54c568','turn_started','daemon','exact','{"snapshot":"7be1bf9480851c868b957495b6c242fd7154d1ef","turn":{"ended_ms":null,"id":"u-fd1b3d05854c","n":1,"prompt":"say hi","run_id":"r-20105b54c568","snapshot_id":"s-d884b985234b","started_ms":1795928879766,"status":"running"}}');
INSERT INTO events VALUES(8,1795928880191,'t-7be4928bc24a','r-20105b54c568','status','daemon','exact','{"generation":1,"program":"/OVERSEER_BASELINE_SOURCE/fixtures/fake-harness/claude-fixture.js","status":"starting"}');
INSERT INTO events VALUES(9,1795928880194,NULL,'r-20105b54c568','mods_applied','daemon','exact','{"snapshot":{"activation":"next_turn","added_bytes":0,"added_bytes_scope":"injected_text_only","applied_fingerprints":[],"binding_snapshot":[{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","id":"builtin-claude-settings-all-agents","locked":false,"mod_id":"claude-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","id":"builtin-codex-settings-all-agents","locked":false,"mod_id":"codex-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","id":"builtin-opencode-settings-all-agents","locked":false,"mod_id":"opencode-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"}],"children":"unknown","context":{"account_id":null,"harness":"claude","harness_version":"claude-fixture 0.0.0 (synthetic)","local_model_selection":false,"model":null,"native_thread_exists":false,"repo_key":"/OVERSEER_BASELINE_REPO/.git","role":"agent","run_id":"r-20105b54c568"},"context_delivery":null,"delivery":"none","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","native_skill_catalog_bytes":null,"outcome":"transport_accepted","outcome_detail":"Existing stdin or supervisor launch accepted the request; model consumption is unverified","outcome_ms":1795928880193,"plan":{"decisions":[{"activation":"next_turn","binding_id":"builtin-claude-settings-all-agents","children":"unknown","delivery":"user_settings","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"The harness''s own settings load in place, as in the plain CLI; Overseer never copies or writes them","required":false,"status":"selected"},{"activation":"next_turn","binding_id":"builtin-claude-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-codex-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This built-in mod is for Codex agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-codex-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This built-in mod is for OpenCode agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"}],"execution_order":[],"revision":0,"rules_text":"","style_text":"","user_settings":{"applied":true,"binding_id":"builtin-claude-settings-all-agents","enabled":true,"harness":"claude","mod_id":"claude-settings","name":"Claude Code settings","off_route":null,"reason":"The harness''s own settings load in place, as in the plain CLI; Overseer never copies or writes them"},"versions":[]},"plan_fingerprint":"0776db5a5843f8b0b39e5ac3b958347896800ba36cbebedfd649382f1b29e32d","planned_fingerprints":[],"run_id":"r-20105b54c568","text":"","text_redacted":false,"transport":"claude","turn_id":"u-fd1b3d05854c"}}');
INSERT INTO events VALUES(10,1795928880451,'t-7be4928bc24a','r-20105b54c568','status','supervisor','exact','{"status":"running","why":"harness process started"}');
INSERT INTO events VALUES(11,1795928880452,'t-7be4928bc24a','r-20105b54c568','session','harness','exact','{"native_id":"fixture-session-1"}');
INSERT INTO events VALUES(12,1795928880453,'t-7be4928bc24a','r-20105b54c568','output','harness','exact','{"role":"system","text":"session started (model fixture)"}');
INSERT INTO events VALUES(13,1795928880453,'t-7be4928bc24a','r-20105b54c568','output','harness','exact','{"role":"assistant","text":"done"}');
INSERT INTO events VALUES(14,1795928880453,'t-7be4928bc24a','r-20105b54c568','usage','harness','exact','{"num_turns":1,"total_cost_usd":null,"usage":{"input_tokens":1,"output_tokens":1}}');
INSERT INTO events VALUES(15,1795928880453,'t-7be4928bc24a','r-20105b54c568','turn_done','harness','exact','{"ok":true,"summary":"done"}');
INSERT INTO events VALUES(16,1795928880581,'t-7be4928bc24a','r-20105b54c568','status','daemon','exact','{"reason":"turn completed; exit 0","status":"completed"}');
INSERT INTO events VALUES(17,1795928881465,'t-0c708e9f78f1','r-b89ced4fae0f','task_created','daemon','exact','{"run":{"attention":null,"capabilities":{"account_login":"not applicable","approvals":"unknown","children":"unknown","effort":"not applicable","file_activity":"unknown (filesystem only)","follow_up":"supported (writes a line to stdin)","images":"not applicable","interrupt":"supported (SIGINT)","launch":"supported","model":"not applicable","output":"supported (raw lines)","permission_mode":"not applicable","quota":"unknown","resume":"unsupported","steer":"unsupported (this agent can''t take messages mid-turn): queued for after the turn","transport":"generic process (stdin/stdout)","usage":"unknown","verification":"protocol tests with fixture executables"},"created_ms":1795928881464,"effort":null,"ended_ms":null,"exit_reason":null,"harness":"generic","harness_version":null,"id":"r-b89ced4fae0f","model":null,"native_id":null,"parent_run_id":null,"process_generation":0,"profile_id":null,"relation_confidence":null,"relation_source":null,"status":"queued","task_id":"t-0c708e9f78f1","title":"/bin/echo hello","workspace_id":"w-0dc69efd256e"},"task":{"archived_ms":null,"created_ms":1795928881083,"fork_commit":"d6221232e79780766a200fb5b23f279b4e8839f3","fork_provenance":"detected candidate: merge-base of main and HEAD (d6221232e79780766a200fb5b23f279b4e8839f3); not recorded when the branch was created","id":"t-0c708e9f78f1","prompt":"","repo_root":"/OVERSEER_BASELINE_REPO","start_snapshot":"s-c8eb9730a375","target_ref":null,"title":"/bin/echo hello","workspace_id":"w-0dc69efd256e"},"workspace":{"branch":"main","common_dir":"/OVERSEER_BASELINE_REPO/.git","created_ms":1795928881083,"id":"w-0dc69efd256e","initial_dirty":{"branch":"main","conflicted":[],"head":"d6221232e79780766a200fb5b23f279b4e8839f3","staged":[],"unsaved_drafts":null,"unstaged":[],"untracked":[]},"kind":"current","owner_run_id":null,"path":"/OVERSEER_BASELINE_REPO","removed_ms":null,"repo_root":"/OVERSEER_BASELINE_REPO"}}');
INSERT INTO events VALUES(18,1795928881467,NULL,NULL,'overseer_message','daemon','exact','{"message":{"card":{"agent":"r-b89ced4fae0f","by":"owner","harness":"generic","kind":"started","prompt":"","repo":"/OVERSEER_BASELINE_REPO","title":"/bin/echo hello"},"id":"m-983df7055b28","seq":2,"source":"card","surface":null,"text":"Started /bin/echo hello (generic) in repo","ts":1795928881466},"session":"os-c11803cca55a","turn":null}');
INSERT INTO events VALUES(19,1795928881847,'t-0c708e9f78f1','r-b89ced4fae0f','turn_started','daemon','exact','{"snapshot":"0c67c718a4c4e55c5384f02e55950f384997476d","turn":{"ended_ms":null,"id":"u-af94e73d73b8","n":1,"prompt":"","run_id":"r-b89ced4fae0f","snapshot_id":"s-8b8e3fe59560","started_ms":1795928881846,"status":"running"}}');
INSERT INTO events VALUES(20,1795928881854,'t-0c708e9f78f1','r-b89ced4fae0f','status','daemon','exact','{"generation":1,"program":"/bin/echo","status":"starting"}');
INSERT INTO events VALUES(21,1795928881856,NULL,'r-b89ced4fae0f','mods_applied','daemon','exact','{"snapshot":{"activation":"next_turn","added_bytes":0,"added_bytes_scope":"injected_text_only","applied_fingerprints":[],"binding_snapshot":[{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","id":"builtin-claude-settings-all-agents","locked":false,"mod_id":"claude-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","id":"builtin-codex-settings-all-agents","locked":false,"mod_id":"codex-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"},{"actor":"default","changed_ms":0,"enabled":true,"filters":{"accounts":[],"harnesses":[],"models":[]},"fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","id":"builtin-opencode-settings-all-agents","locked":false,"mod_id":"opencode-settings","required":false,"scope":{"kind":"all_agents"},"version":"1"}],"children":"unknown","context":{"account_id":null,"harness":"generic","harness_version":null,"local_model_selection":false,"model":null,"native_thread_exists":false,"repo_key":"/OVERSEER_BASELINE_REPO/.git","role":"agent","run_id":"r-b89ced4fae0f"},"context_delivery":null,"delivery":"none","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","native_skill_catalog_bytes":null,"outcome":"transport_accepted","outcome_detail":"Existing stdin or supervisor launch accepted the request; model consumption is unverified","outcome_ms":1795928881855,"plan":{"decisions":[{"activation":"next_turn","binding_id":"builtin-claude-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This built-in mod is for Claude Code agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-claude-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"e7b006723739a3684d4f90f12feb8dbae6c64e65824b8c5e111036e34ca2930e","mod_id":"claude-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-codex-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This built-in mod is for Codex agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-codex-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"0e1970b394bdd6a5af058f0337887166c970bf167965b1baa6e85fb191862074","mod_id":"codex-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-all-agents","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This built-in mod is for OpenCode agents","required":false,"status":"not_for_harness"},{"activation":"next_turn","binding_id":"builtin-opencode-settings-overseer","children":"unknown","delivery":"unsupported","fingerprint":"ee6cb6d72b775b0fb2ba6e5874df084c87198da73a3572c20e492d1f2a7b5aae","mod_id":"opencode-settings","reason":"This binding targets another scope","required":false,"status":"not_in_scope"}],"execution_order":[],"revision":0,"rules_text":"","style_text":"","versions":[]},"plan_fingerprint":"34a348947109aeaa084a2e8ce05363b65caa99c0e49207a5921132522589a51c","planned_fingerprints":[],"run_id":"r-b89ced4fae0f","text":"","text_redacted":false,"transport":"generic","turn_id":"u-af94e73d73b8"}}');
INSERT INTO events VALUES(22,1795928882113,'t-0c708e9f78f1','r-b89ced4fae0f','status','supervisor','exact','{"status":"running","why":"harness process started"}');
INSERT INTO events VALUES(23,1795928882114,'t-0c708e9f78f1','r-b89ced4fae0f','output','harness','exact','{"role":"stdout","text":"hello"}');
INSERT INTO events VALUES(24,1795928882118,'t-0c708e9f78f1','r-b89ced4fae0f','status','daemon','exact','{"reason":"exit 0","status":"completed"}');
INSERT INTO events VALUES(25,1795928882191,'t-0c708e9f78f1',NULL,'task_archived','user','exact','{"archived":true}');
INSERT INTO events VALUES(26,1795928882197,NULL,NULL,'client_preferences','user','exact','{"changed":true}');
CREATE TABLE auto_measurements(
              event_seq INTEGER PRIMARY KEY, observed_ms INTEGER NOT NULL, task_id TEXT NOT NULL,
              run_id TEXT NOT NULL, harness TEXT NOT NULL, profile_id TEXT, model TEXT, effort TEXT,
              input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
              reasoning_output_tokens INTEGER, cost_usd REAL);
CREATE TABLE auto_daily_aggregates(
              day_ms INTEGER NOT NULL, harness TEXT NOT NULL, profile_id TEXT NOT NULL,
              model TEXT NOT NULL, effort TEXT NOT NULL, last_observed_ms INTEGER NOT NULL, samples INTEGER NOT NULL,
              input_observations INTEGER NOT NULL, input_tokens INTEGER NOT NULL,
              output_observations INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
              cached_input_observations INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL,
              reasoning_output_observations INTEGER NOT NULL, reasoning_output_tokens INTEGER NOT NULL,
              cost_observations INTEGER NOT NULL, cost_usd REAL NOT NULL,
              PRIMARY KEY(day_ms,harness,profile_id,model,effort));
CREATE TABLE auto_quota_observations(
              event_seq INTEGER PRIMARY KEY, pool_id TEXT NOT NULL, source TEXT NOT NULL,
              observed_ms INTEGER NOT NULL, snapshot TEXT NOT NULL);
CREATE TABLE auto_account_selections(
              task_id TEXT PRIMARY KEY, root_run_id TEXT NOT NULL, profiles TEXT NOT NULL,
              origin TEXT NOT NULL CHECK(origin IN ('auto_root','manual_dispatch')));
CREATE TABLE auto_account_waits(
              work_unit_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
              kind TEXT NOT NULL CHECK(kind IN ('root','child')), parent_run_id TEXT,
              profiles TEXT NOT NULL, response TEXT NOT NULL);
CREATE TABLE auto_account_wait_decisions(
              work_unit_id TEXT PRIMARY KEY REFERENCES auto_account_waits(work_unit_id), response TEXT NOT NULL);
CREATE TABLE swarm_account_selections(
              run_id TEXT PRIMARY KEY, targets TEXT NOT NULL, profiles TEXT NOT NULL);
CREATE TABLE swarm_account_tasks(
              task_id TEXT PRIMARY KEY, swarm_run_id TEXT NOT NULL REFERENCES swarm_account_selections(run_id));
CREATE TABLE auto_account_identity(
              profile_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
              observed_ms INTEGER NOT NULL);
CREATE TABLE auto_account_plans(
              profile_id TEXT PRIMARY KEY, plan TEXT, observed_ms INTEGER NOT NULL);
CREATE TABLE auto_model_catalogs(
              profile_id TEXT PRIMARY KEY, observed_ms INTEGER NOT NULL, catalog TEXT NOT NULL);
CREATE TABLE auto_thread_usage_observations(
              id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL,
              profile_id TEXT NOT NULL, read_account_generation INTEGER NOT NULL,
              attribution TEXT NOT NULL, observed_ms INTEGER NOT NULL,
              source TEXT NOT NULL, estimate TEXT NOT NULL);
CREATE TABLE auto_run_account_evidence(
              run_id TEXT PRIMARY KEY REFERENCES runs(id), profile_id TEXT NOT NULL,
              first_generation INTEGER NOT NULL, last_generation INTEGER NOT NULL,
              observed_turns INTEGER NOT NULL, consistent INTEGER NOT NULL,
              plan_type TEXT, plan_consistent INTEGER NOT NULL DEFAULT 0);
CREATE TABLE managed_work_units(
              work_unit_id TEXT PRIMARY KEY, parent_run_id TEXT NOT NULL REFERENCES runs(id),
              child_run_id TEXT NOT NULL UNIQUE REFERENCES runs(id),
              request_hash TEXT NOT NULL, created_ms INTEGER NOT NULL,
              result_event_seq INTEGER, result_delivery TEXT,
              result_delivery_enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE auto_launch_intents(
              work_unit_id TEXT PRIMARY KEY, parent_run_id TEXT NOT NULL REFERENCES runs(id),
              requirements_hash TEXT NOT NULL, route_id TEXT NOT NULL,
              account_generation INTEGER, phase TEXT NOT NULL, created_ms INTEGER NOT NULL,
              execution_budget_ms INTEGER,
              planned_branch TEXT, planned_path TEXT, snapshot_id TEXT, snapshot_commit TEXT,
              launch_request TEXT,
              decision_event_seq INTEGER REFERENCES events(seq) ON DELETE SET NULL);
CREATE TABLE auto_root_intents(
              work_unit_id TEXT PRIMARY KEY, requirements_hash TEXT NOT NULL,
              repo_root TEXT NOT NULL, workspace_mode TEXT NOT NULL,
              route_id TEXT NOT NULL, account_generation INTEGER, phase TEXT NOT NULL,
              task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
              run_id TEXT NOT NULL UNIQUE REFERENCES runs(id),
              workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id),
              created_ms INTEGER NOT NULL,
              decision_event_seq INTEGER REFERENCES events(seq) ON DELETE SET NULL);
CREATE TABLE auto_pool_claims(
              work_unit_id TEXT PRIMARY KEY,
              pool_id TEXT NOT NULL, account_generation INTEGER,
              state TEXT NOT NULL CHECK(state IN ('active','uncertain','released')),
              created_ms INTEGER NOT NULL, released_ms INTEGER);
CREATE TABLE shared_booking_intents(
              work_unit_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
              caller TEXT NOT NULL, route_id TEXT NOT NULL, profile_id TEXT NOT NULL,
              quota_profile_id TEXT NOT NULL, account_generation INTEGER NOT NULL,
              quota_event_seq INTEGER NOT NULL, phase TEXT NOT NULL
                CHECK(phase IN ('booked','uncertain','released')),
              created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, launch_hash TEXT, workspace_path TEXT, slot_held INTEGER NOT NULL DEFAULT 0, writer_held INTEGER NOT NULL DEFAULT 0, effects_claimed_ms INTEGER, run_id TEXT, bound_ms INTEGER, settled_ms INTEGER, outcome TEXT, draw_source TEXT, draw_provenance TEXT, swarm_run_id TEXT, swarm_attempt_id TEXT, swarm_owner_generation INTEGER, predecessor_run_id TEXT, successor_task_id TEXT);
CREATE TABLE shared_booking_windows(
              work_unit_id TEXT NOT NULL REFERENCES shared_booking_intents(work_unit_id),
              pool_id TEXT NOT NULL, window_key TEXT NOT NULL,
              amount_milli INTEGER NOT NULL CHECK(amount_milli > 0),
              actual_milli INTEGER,
              actual_event_seq INTEGER,
              PRIMARY KEY(work_unit_id,pool_id,window_key));
CREATE TABLE app_slot_holds(
              id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_ms INTEGER NOT NULL);
CREATE TABLE overseer_tokens(
              sha TEXT PRIMARY KEY, run_id TEXT NOT NULL, role TEXT NOT NULL, created_ms INTEGER NOT NULL, native_turn_id TEXT, revoked_ms INTEGER);
CREATE TABLE conflicts(
              id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, repo TEXT NOT NULL, run_a TEXT NOT NULL,
              run_b TEXT, target TEXT, paths TEXT NOT NULL, first_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL,
              state TEXT NOT NULL, resolution TEXT, closed_ms INTEGER, lines TEXT NOT NULL DEFAULT '{}');
CREATE TABLE areas(
              run_id TEXT NOT NULL, path TEXT NOT NULL, set_by TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY(run_id, path));
CREATE TABLE claim_refusals(
              id TEXT PRIMARY KEY, resource TEXT NOT NULL, claimant_kind TEXT NOT NULL, claimant_run TEXT NOT NULL, claimant_job TEXT,
              holder_kind TEXT NOT NULL, holder_run TEXT NOT NULL, holder_job TEXT, holder_resource TEXT NOT NULL,
              created_ms INTEGER NOT NULL, notified_ms INTEGER);
CREATE TABLE run_roles(run_id TEXT PRIMARY KEY, role TEXT NOT NULL);
CREATE TABLE turn_sources(turn_id TEXT PRIMARY KEY, source TEXT NOT NULL, detail TEXT);
CREATE TABLE turn_prefaces(turn_id TEXT PRIMARY KEY, text TEXT NOT NULL);
CREATE TABLE turn_entries(turn_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, session TEXT, entry TEXT NOT NULL);
CREATE TABLE overseer_sessions(
              id TEXT PRIMARY KEY, started_ms INTEGER NOT NULL, archived_ms INTEGER, harness TEXT, model TEXT, run_id TEXT, task_id TEXT,
              level TEXT NOT NULL DEFAULT 'ask_first', last_seq INTEGER NOT NULL DEFAULT 0, last_turn_ms INTEGER, last_cause TEXT);
INSERT INTO overseer_sessions VALUES('os-c11803cca55a',1795928878185,NULL,NULL,NULL,NULL,NULL,'ask_first',0,NULL,NULL);
CREATE TABLE overseer_messages(
              seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, session_id TEXT NOT NULL, ts INTEGER NOT NULL,
              source TEXT NOT NULL, surface TEXT, text TEXT NOT NULL, card TEXT);
INSERT INTO overseer_messages VALUES(1,'m-96b7954a5928','os-c11803cca55a',1795928879397,'card',NULL,'Started Baseline agent (claude) in repo','{"agent":"r-20105b54c568","by":"owner","harness":"claude","kind":"started","prompt":"say hi","repo":"/OVERSEER_BASELINE_REPO","title":"Baseline agent"}');
INSERT INTO overseer_messages VALUES(2,'m-983df7055b28','os-c11803cca55a',1795928881466,'card',NULL,'Started /bin/echo hello (generic) in repo','{"agent":"r-b89ced4fae0f","by":"owner","harness":"generic","kind":"started","prompt":"","repo":"/OVERSEER_BASELINE_REPO","title":"/bin/echo hello"}');
CREATE TABLE overseer_proposals(
              id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT, ts INTEGER NOT NULL, actions TEXT NOT NULL,
              state TEXT NOT NULL, source TEXT, answered_by TEXT, answered_ms INTEGER, surface TEXT, result TEXT, settle_until INTEGER, cause TEXT);
CREATE TABLE overseer_pending(session_id TEXT NOT NULL, message_id TEXT, ts INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE landings(
              workspace_id TEXT PRIMARY KEY, state TEXT NOT NULL, target TEXT, branch TEXT, commit_sha TEXT, url TEXT, files TEXT, ms INTEGER NOT NULL);
CREATE TABLE holds(
              run_id TEXT PRIMARY KEY, set_by TEXT NOT NULL, reason TEXT NOT NULL, set_ms INTEGER NOT NULL, release_on TEXT NOT NULL, card_id TEXT);
CREATE TABLE guardrails(
              id TEXT PRIMARY KEY, run_id TEXT NOT NULL, set_by TEXT NOT NULL, words TEXT NOT NULL, allow TEXT NOT NULL, deny TEXT NOT NULL,
              hold_on_cross INTEGER NOT NULL, enforcement TEXT NOT NULL, created_ms INTEGER NOT NULL, removed_ms INTEGER);
CREATE TABLE guardrail_crossings(guardrail_id TEXT NOT NULL, run_id TEXT NOT NULL, paths TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE dispatches(
              id TEXT PRIMARY KEY, card_id TEXT NOT NULL, run_id TEXT NOT NULL, action TEXT NOT NULL, delivery TEXT NOT NULL, message TEXT NOT NULL,
              why TEXT NOT NULL, state TEXT NOT NULL, held_ms INTEGER NOT NULL, sent_ms INTEGER, delivered_ms INTEGER, picked_ms INTEGER, answered_ms INTEGER, turn_id TEXT);
CREATE TABLE cadences(run_id TEXT PRIMARY KEY, cadence TEXT NOT NULL, set_by TEXT NOT NULL, set_ms INTEGER NOT NULL);
CREATE TABLE check_in_queue(run_id TEXT NOT NULL, reason TEXT NOT NULL, ts INTEGER NOT NULL, not_before INTEGER NOT NULL DEFAULT 0);
CREATE TABLE owed_reports(run_id TEXT NOT NULL, ended_ms INTEGER NOT NULL, status TEXT NOT NULL, due_ms INTEGER NOT NULL, created_ms INTEGER NOT NULL,
              state TEXT NOT NULL DEFAULT 'owed', turn_ms INTEGER, settled_ms INTEGER, how TEXT, message_id TEXT, checked INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(run_id, ended_ms));
INSERT INTO owed_reports VALUES('r-20105b54c568',1795928880581,'completed',1795928910581,1795928880584,'owed',NULL,NULL,NULL,NULL,1);
INSERT INTO owed_reports VALUES('r-b89ced4fae0f',1795928882118,'completed',1795928912118,1795928882122,'owed',NULL,NULL,NULL,NULL,1);
CREATE TABLE check_ins(run_id TEXT NOT NULL, ts INTEGER NOT NULL, result TEXT NOT NULL, reason TEXT NOT NULL, left_out TEXT NOT NULL);
CREATE TABLE free_checks(run_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE circles(run_id TEXT PRIMARY KEY, detail TEXT NOT NULL, count INTEGER NOT NULL);
CREATE TABLE tool_inputs(run_id TEXT NOT NULL, tool_id TEXT NOT NULL, input TEXT NOT NULL, PRIMARY KEY(run_id, tool_id));
CREATE TABLE overseer_turns(ts INTEGER NOT NULL, session_id TEXT NOT NULL, cause TEXT NOT NULL, turn_id TEXT);
CREATE TABLE queued_messages(
              run_id TEXT NOT NULL, ts INTEGER NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, detail TEXT,
              delivered_ms INTEGER, turn_id TEXT);
CREATE TABLE agent_goals(run_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,content TEXT NOT NULL);
CREATE TABLE agent_goal_queue(queue_row INTEGER PRIMARY KEY,run_id TEXT NOT NULL,revision INTEGER NOT NULL,role TEXT NOT NULL);
CREATE TABLE agent_goal_turns(turn_id TEXT PRIMARY KEY,run_id TEXT NOT NULL,revision INTEGER NOT NULL,role TEXT NOT NULL,accepted INTEGER NOT NULL,native_turn TEXT,generation INTEGER);
CREATE TABLE agent_goal_results(turn_id TEXT NOT NULL,tool_id TEXT NOT NULL,exit_code INTEGER NOT NULL,evidence TEXT NOT NULL,PRIMARY KEY(turn_id,tool_id));
CREATE TABLE overseer_global_goal(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,content TEXT NOT NULL);
CREATE TABLE overseer_global_goal_revisions(
              revision INTEGER PRIMARY KEY,prior_revision INTEGER NOT NULL,
              prior_content TEXT NOT NULL,new_content TEXT NOT NULL,
              removed_part_ids TEXT NOT NULL,proposal_id TEXT NOT NULL UNIQUE,
              approved_by TEXT NOT NULL,approved_ms INTEGER NOT NULL);
CREATE TABLE overseer_global_goal_due(
              id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,
              due_seq INTEGER NOT NULL,checked_seq INTEGER NOT NULL,
              reason TEXT NOT NULL,run_id TEXT,turn_id TEXT,updated_ms INTEGER NOT NULL);
CREATE TABLE overseer_global_goal_check(
              id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,
              due_seq INTEGER NOT NULL,phase TEXT NOT NULL,turn_id TEXT,reason TEXT,created_ms INTEGER NOT NULL);
CREATE TABLE overseer_global_goal_result(
              turn_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,due_seq INTEGER NOT NULL,
              result TEXT NOT NULL,reason TEXT NOT NULL,evidence TEXT NOT NULL,recorded_ms INTEGER NOT NULL);
CREATE TABLE overseer_global_goal_part_result(
              turn_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,due_seq INTEGER NOT NULL,
              part_id TEXT NOT NULL,run_id TEXT NOT NULL,request_id TEXT NOT NULL);
CREATE TABLE overseer_global_goal_actions(
              proposal_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,checker_turn_id TEXT NOT NULL);
CREATE TABLE overseer_global_goal_progress(
              turn_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,event_seq INTEGER NOT NULL,changed INTEGER NOT NULL);
CREATE TABLE opencode_observations(
                run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
                root_native TEXT NOT NULL,
                item TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY(run_id, root_native, item)
            );
CREATE TABLE queue_states(run_id TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0, serial INTEGER NOT NULL DEFAULT 0);
CREATE TABLE queue_owners(run_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);
CREATE TABLE channels(run_id TEXT PRIMARY KEY, briefing INTEGER NOT NULL, channel INTEGER NOT NULL, set_by TEXT NOT NULL, set_ms INTEGER NOT NULL);
CREATE TABLE briefings(run_id TEXT NOT NULL, ts INTEGER NOT NULL, text TEXT NOT NULL, how TEXT NOT NULL);
CREATE TABLE agent_messages(
              id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, body TEXT NOT NULL,
              answer TEXT, answered_ms INTEGER);
CREATE TABLE shares(
              id TEXT PRIMARY KEY, ts INTEGER NOT NULL, from_run TEXT, to_run TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL,
              bytes INTEGER NOT NULL, inline_bytes INTEGER NOT NULL, file TEXT, proposal TEXT, content_id TEXT NOT NULL, withdrawn_ms INTEGER, branch TEXT, commit_sha TEXT);
CREATE TABLE share_denials(run_id TEXT PRIMARY KEY, set_by TEXT NOT NULL, set_ms INTEGER NOT NULL);
CREATE TABLE watches(
              id TEXT PRIMARY KEY, subject TEXT NOT NULL, watcher TEXT NOT NULL DEFAULT '', brief TEXT NOT NULL, mode TEXT NOT NULL, hold_on_stop INTEGER NOT NULL,
              harness TEXT NOT NULL, model TEXT, profile_id TEXT, effort TEXT, route_trace TEXT, set_by TEXT NOT NULL, created_ms INTEGER NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, last_snapshot TEXT,
              wakes INTEGER NOT NULL DEFAULT 0, budget INTEGER NOT NULL, copy_workspace TEXT, copy_path TEXT, ended_ms INTEGER, end_reason TEXT);
CREATE TABLE watch_wakes(watch_id TEXT NOT NULL, ts INTEGER NOT NULL, reason TEXT NOT NULL, seq INTEGER NOT NULL);
CREATE TABLE watch_finish_queue(subject TEXT PRIMARY KEY, not_before INTEGER NOT NULL);
CREATE TABLE denied_permissions(run_id TEXT NOT NULL, tool TEXT NOT NULL, detail TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE findings(
              id TEXT PRIMARY KEY, watch_id TEXT NOT NULL, watcher TEXT NOT NULL, subject TEXT NOT NULL, ts INTEGER NOT NULL, result TEXT NOT NULL,
              text TEXT NOT NULL, snapshot TEXT);
CREATE TABLE mod_artifact_references(
            generation TEXT PRIMARY KEY, run_id TEXT NOT NULL, turn_id TEXT NOT NULL,
            process_generation INTEGER NOT NULL, binding_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
            creator TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('acquired','preparing','active','released')),
            supervisor TEXT, created_ms INTEGER NOT NULL, released_ms INTEGER, outcome TEXT,
            terminal_proof TEXT, operation_cleanup_ms INTEGER, operation_identity TEXT);
CREATE TABLE mod_raw_results(
            run_id TEXT NOT NULL, turn_id TEXT NOT NULL, call_id TEXT NOT NULL,
            harness TEXT NOT NULL, tool TEXT NOT NULL, command_json TEXT NOT NULL,
            stdout BLOB NOT NULL, stderr BLOB NOT NULL, exit_status INTEGER,
            completed INTEGER NOT NULL, interrupted INTEGER NOT NULL,
            raw_sha256 TEXT NOT NULL, disposition TEXT NOT NULL,
            transformed_bytes INTEGER, retrieval_overhead_bytes INTEGER, created_ms INTEGER NOT NULL,
            PRIMARY KEY(turn_id,call_id));
CREATE TABLE mod_hook_calls(
            seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, turn_id TEXT,
            hook TEXT NOT NULL, mod_id TEXT NOT NULL, fingerprint TEXT NOT NULL, harness TEXT NOT NULL,
            status TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL);
CREATE TABLE swarm_serial_audit_turns(
          run_id TEXT NOT NULL, owner_generation INTEGER NOT NULL,
          executor_run_id TEXT NOT NULL, process_generation INTEGER NOT NULL,
          route TEXT NOT NULL, attempt_id TEXT UNIQUE, state TEXT NOT NULL,
          completion TEXT, report TEXT, reason TEXT,
          created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
          last_polled_ms INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(executor_run_id,process_generation)
        );
CREATE TABLE swarm_runs(
          id TEXT PRIMARY KEY,
          category TEXT NOT NULL,
          category_key TEXT NOT NULL,
          objective TEXT NOT NULL,
          repository_scope TEXT,
          source_change_permission TEXT NOT NULL DEFAULT 'none'
            CHECK(source_change_permission IN ('none','isolated')),
          status TEXT NOT NULL,
          stop_reason TEXT,
          stalled_from TEXT,
          stall_reason TEXT,
          no_progress_turns INTEGER NOT NULL DEFAULT 0,
          failed_planning_turns INTEGER NOT NULL DEFAULT 0,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          control_revision INTEGER NOT NULL DEFAULT 0,
          limit_revision INTEGER NOT NULL DEFAULT 0,
          allowed_targets TEXT NOT NULL,
          policy TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_start_confirmations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          readback_sha256 TEXT NOT NULL,
          readback TEXT NOT NULL,
          confirmed_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_native_batches(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          generation INTEGER NOT NULL,
          turn_id TEXT NOT NULL,
          turn_token TEXT NOT NULL,
          claimed_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_create_requests(
          request_scope TEXT NOT NULL,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(request_scope,request_id)
        );
CREATE TABLE swarm_revision_requests(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_requirement_changes(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          applied_revision INTEGER,
          applied_ms INTEGER,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_stop_requests(
          request_scope TEXT NOT NULL,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(request_scope,request_id)
        );
CREATE TABLE swarm_limit_events(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          expected_revision INTEGER NOT NULL,
          limit_revision INTEGER NOT NULL,
          old_max_workers INTEGER NOT NULL,
          new_max_workers INTEGER NOT NULL,
          request_max_workers INTEGER,
          request_backlog_max INTEGER,
          old_backlog_max INTEGER,
          new_backlog_max INTEGER,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id),
          UNIQUE(run_id,limit_revision)
        );
CREATE TABLE swarm_deadline_extensions(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          expected_deadline_at_ms INTEGER NOT NULL,
          additional_ms INTEGER NOT NULL,
          old_deadline_at_ms INTEGER NOT NULL,
          new_deadline_at_ms INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_target_changes(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_estimate_revocations(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_availability(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          state TEXT NOT NULL CHECK(state IN ('eligible','blocked')),
          reason TEXT,
          eligible_targets TEXT NOT NULL,
          purpose TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          snapshot_sha256 TEXT NOT NULL,
          allowance_windows TEXT NOT NULL DEFAULT '[]',
          allowance_window_count INTEGER NOT NULL DEFAULT 0,
          observed_ms INTEGER NOT NULL,
          expires_ms INTEGER NOT NULL,
          wake_count INTEGER NOT NULL DEFAULT 0,
          updated_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_benefit_decisions(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL,
          wave INTEGER NOT NULL,
          request_sha256 TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('serial','parallel','blocked')),
          reason TEXT NOT NULL,
          max_parallel_workers INTEGER NOT NULL,
          job_ids TEXT NOT NULL,
          estimate_json TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,revision,wave)
        );
CREATE TABLE swarm_benefit_attempt_outcomes(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          wave INTEGER NOT NULL,
          job_id TEXT NOT NULL,
          estimate_elapsed_ms INTEGER NOT NULL,
          estimate_usage_milli TEXT NOT NULL,
          actual_elapsed_ms INTEGER,
          actual_usage_milli TEXT,
          actual_source TEXT,
          observed_ms INTEGER,
          FOREIGN KEY(run_id,revision,wave)
            REFERENCES swarm_benefit_decisions(run_id,revision,wave)
        );
CREATE TABLE swarm_jobs(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          plan_revision INTEGER NOT NULL,
          title TEXT NOT NULL,
          acceptance TEXT NOT NULL,
          deps TEXT NOT NULL,
          resource_claims TEXT NOT NULL DEFAULT '[]',
          required_capabilities TEXT NOT NULL DEFAULT '[]',
          budget_role TEXT NOT NULL DEFAULT 'worker' CHECK(budget_role IN ('worker','finishing')),
          status TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          deadline_at_ms INTEGER,
          stop_reason TEXT,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,id)
        );
CREATE TABLE swarm_attempts(
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          token_sha256 TEXT NOT NULL,
          status TEXT NOT NULL,
          executor TEXT NOT NULL DEFAULT 'worker' CHECK(executor IN ('worker','director')),
          executor_run_id TEXT,
          created_ms INTEGER NOT NULL,
          FOREIGN KEY(run_id,job_id) REFERENCES swarm_jobs(run_id,id)
        );
CREATE TABLE swarm_messages(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          message_id TEXT NOT NULL,
          job_id TEXT,
          attempt_id TEXT,
          sender TEXT NOT NULL,
          recipient TEXT NOT NULL,
          kind TEXT NOT NULL,
          revision INTEGER NOT NULL,
          payload TEXT NOT NULL,
          phase TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          UNIQUE(run_id,message_id)
        );
CREATE TABLE swarm_operation_order(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          kind TEXT NOT NULL CHECK(kind IN ('result','accept','revoke','stop')),
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_claims(
          resource TEXT NOT NULL,
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('read','write')),
          status TEXT NOT NULL CHECK(status IN ('active','released')),
          revision INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(resource,run_id,job_id),
          FOREIGN KEY(run_id,job_id) REFERENCES swarm_jobs(run_id,id)
        );
CREATE TABLE swarm_resource_observations(
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          resource TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('read','write')),
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(attempt_id,resource)
        );
CREATE TABLE swarm_resource_contamination(
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          resource TEXT NOT NULL,
          peer_run_id TEXT NOT NULL,
          peer_job_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,job_id,attempt_id,resource,peer_run_id,peer_job_id)
        );
CREATE TABLE swarm_artifacts(
          id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          source_revision INTEGER NOT NULL,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,id),
          FOREIGN KEY(run_id,job_id) REFERENCES swarm_jobs(run_id,id)
        );
CREATE TABLE swarm_integrations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          repo_root TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          branch TEXT NOT NULL,
          current_commit TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_integrated_artifacts(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          artifact_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          commit_sha TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
CREATE TABLE swarm_verifications(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          commit_sha TEXT NOT NULL,
          verifier_sha256 TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('running','passed','failed','interrupted')),
          exit_code INTEGER,
          stdout TEXT NOT NULL DEFAULT '',
          stderr TEXT NOT NULL DEFAULT '',
          created_ms INTEGER NOT NULL,
          finished_ms INTEGER, native_spec TEXT, native_supervisor TEXT, native_phase TEXT, native_receipt TEXT,
          UNIQUE(run_id,request_id)
        );
CREATE TABLE swarm_integration_intents(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          artifact_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          prior_commit TEXT NOT NULL,
          expected_tree TEXT NOT NULL,
          artifact_sha256 TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_artifact_revocations(
          run_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id,target_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
CREATE TABLE swarm_artifact_grants(
          run_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id,target_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
CREATE TABLE swarm_decisions(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          decision TEXT NOT NULL,
          evidence TEXT NOT NULL,
          reviewed_message_seq INTEGER NOT NULL DEFAULT 0,
          created_ms INTEGER NOT NULL,
          UNIQUE(run_id,job_id,attempt_id,decision)
        );
CREATE TABLE swarm_conflicts(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          conflict_id TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          left_job_id TEXT NOT NULL,
          left_artifact_id TEXT NOT NULL,
          right_job_id TEXT NOT NULL,
          right_artifact_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('open','resolved','unresolved')),
          outcome TEXT,
          reproduction_job_id TEXT,
          reproduction_artifact_id TEXT,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,conflict_id)
        );
CREATE TABLE swarm_completions(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          request_sha256 TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          summary TEXT NOT NULL,
          verification TEXT NOT NULL,
          checks TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_partial_reports(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_sha256 TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          reason TEXT NOT NULL CHECK(length(reason)>0 AND length(reason)<=128),
          summary TEXT NOT NULL,
          limitations TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_completion_invalidations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_completions(run_id),
          reason TEXT NOT NULL,
          resource TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_director_turns(
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          token_sha256 TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('active','complete')),
          accepted_decision_id_at_claim INTEGER NOT NULL DEFAULT 0,
          resolved_conflict_count_at_claim INTEGER NOT NULL DEFAULT 0,
          message_seq_at_claim INTEGER NOT NULL DEFAULT 0,
          applied_count INTEGER NOT NULL DEFAULT 0,
          pending_review_count INTEGER NOT NULL DEFAULT 0,
          created_ms INTEGER NOT NULL,
          completed_ms INTEGER
        );
CREATE TABLE swarm_audit_checks(
          attempt_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          worker_run_id TEXT NOT NULL,
          pinned TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK(outcome IN ('clean','changed','unavailable')),
          changes TEXT NOT NULL,
          evidence_ref TEXT,
          checked_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_director_owners(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          generation INTEGER NOT NULL,
          token_sha256 TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('active','released')),
          created_ms INTEGER NOT NULL,
          renewed_ms INTEGER NOT NULL,
          lease_expires_ms INTEGER NOT NULL,
          overseer_run_id TEXT REFERENCES runs(id),
          supervised_launch INTEGER NOT NULL DEFAULT 0 CHECK(supervised_launch IN (0,1)),
          launch_phase TEXT CHECK(launch_phase IN ('reserved','linked','spawn_requested'))
        );
CREATE TABLE swarm_director_turn_messages(
          turn_id TEXT NOT NULL REFERENCES swarm_director_turns(id),
          seq INTEGER NOT NULL REFERENCES swarm_messages(seq),
          PRIMARY KEY(turn_id,seq)
        );
CREATE TABLE swarm_policy_settings(
          scope TEXT NOT NULL CHECK(scope IN ('application','category')),
          scope_key TEXT NOT NULL,
          policy TEXT NOT NULL,
          allowed_targets TEXT NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(scope,scope_key)
        );
CREATE TABLE swarm_allocations(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          pool_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          allocation_milli INTEGER NOT NULL,
          reserve_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,pool_id,window_id)
        );
CREATE TABLE swarm_pool_caps(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          pool_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          allocation_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,pool_id,window_id)
        );
CREATE TABLE swarm_admissions(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          target_id TEXT NOT NULL,
          target_harness TEXT,
          target_profile_id TEXT,
          target_model TEXT,
          target_effort TEXT,
          native_launch TEXT,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
CREATE TABLE swarm_admission_observations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('blocked','admitted')),
          reason TEXT,
          observed_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_reservations(
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          pool_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          amount_milli INTEGER NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('active','uncertain','reconciled')),
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(attempt_id,pool_id,window_id)
        );
CREATE TABLE swarm_growth(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          wave_start_ms INTEGER NOT NULL,
          admitted_count INTEGER NOT NULL
        );
CREATE TABLE swarm_scheduler_cursor(
          id INTEGER PRIMARY KEY CHECK(id=1),
          last_category_key TEXT NOT NULL
        );
CREATE TABLE swarm_scheduler_admissions(
          request_id TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL UNIQUE REFERENCES swarm_attempts(id),
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_dispatch_intents(
          request_id TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL,
          request_json TEXT NOT NULL,
          failure_injected INTEGER NOT NULL DEFAULT 0 CHECK(failure_injected IN (0,1)),
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_review_gate(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          held INTEGER NOT NULL CHECK(held IN (0,1))
        );
CREATE TABLE swarm_worker_launches(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          job_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          overseer_run_id TEXT UNIQUE REFERENCES runs(id),
          created_ms INTEGER NOT NULL,
          launch_phase TEXT CHECK(launch_phase IN ('reserved','linked','spawn_requested')),
          source_binding TEXT
        );
CREATE TABLE swarm_stop_signals(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          overseer_run_id TEXT NOT NULL REFERENCES runs(id),
          attempts INTEGER NOT NULL,
          last_attempt_ms INTEGER NOT NULL,
          last_outcome TEXT NOT NULL CHECK(last_outcome IN ('requested','unconfirmed')),
          PRIMARY KEY(run_id,overseer_run_id)
        );
CREATE TABLE swarm_worker_liveness(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          state TEXT NOT NULL CHECK(state IN ('reachable','suspect','unknown')),
          unreachable_since_ms INTEGER,
          last_sample_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_effects(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          effect_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          revision INTEGER NOT NULL,
          operation_sha256 TEXT NOT NULL,
          outcome TEXT NOT NULL CHECK(outcome IN ('unknown','applied')),
          proof_artifact_id TEXT,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,effect_id),
          FOREIGN KEY(run_id,job_id) REFERENCES swarm_jobs(run_id,id)
        );
CREATE TABLE swarm_findings(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          finding_id TEXT NOT NULL,
          title TEXT NOT NULL,
          root_cause TEXT,
          merged_into TEXT,
          created_revision INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id)
        );
CREATE TABLE swarm_finding_evidence(
          run_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id,job_id,artifact_id,endpoint),
          FOREIGN KEY(run_id,finding_id) REFERENCES swarm_findings(run_id,finding_id)
        );
CREATE TABLE swarm_finding_entries(
          run_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          entry TEXT NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id,endpoint)
        );
CREATE TABLE swarm_reproductions(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          finding_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          budget_unit TEXT NOT NULL,
          budget_milli INTEGER NOT NULL CHECK(budget_milli > 0),
          created_revision INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id),
          UNIQUE(run_id,job_id),
          FOREIGN KEY(run_id,job_id) REFERENCES swarm_jobs(run_id,id)
        );
CREATE TABLE swarm_reproduction_sources(
          run_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,message_id)
        );
CREATE TABLE swarm_session_reuse(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL,
          from_attempt TEXT NOT NULL REFERENCES swarm_attempts(id),
          native_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE swarm_reproduction_charges(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          amount_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL
        );
CREATE TABLE broker_envelopes(
          id TEXT PRIMARY KEY,
          origin TEXT NOT NULL CHECK(origin IN ('swarm','agent')),
          scope TEXT NOT NULL,
          message_id TEXT NOT NULL,
          sender TEXT NOT NULL,
          recipient TEXT NOT NULL,
          kind TEXT NOT NULL,
          phase TEXT NOT NULL CHECK(phase IN ('queued','delivered','applied','refused')),
          received_ms INTEGER NOT NULL,
          delivered_ms INTEGER,
          applied_ms INTEGER
        );
CREATE TABLE permission_answers(run_id TEXT NOT NULL, request_id TEXT NOT NULL, allow INTEGER NOT NULL, by TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(run_id, request_id));
CREATE TABLE native_pending_requests(
        key TEXT PRIMARY KEY, process_run_id TEXT NOT NULL REFERENCES runs(id),
        display_run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL,
        native_id TEXT NOT NULL, protocol TEXT NOT NULL, envelope TEXT NOT NULL,
        offer_digest TEXT NOT NULL, projection TEXT NOT NULL, revision INTEGER NOT NULL,
        lifecycle TEXT NOT NULL, arrival_seq INTEGER NOT NULL, changed_seq INTEGER NOT NULL,
        created_ms INTEGER NOT NULL, delivery_token TEXT, answer_digest TEXT,
        UNIQUE(process_run_id,generation,native_id));
CREATE TABLE native_turn_contexts(
        process_run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL,
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, active INTEGER NOT NULL,
        PRIMARY KEY(process_run_id,generation,thread_id));
CREATE TABLE native_answer_attempts(
        delivery_token TEXT PRIMARY KEY, request_key TEXT NOT NULL REFERENCES native_pending_requests(key),
        generation INTEGER NOT NULL, answer_digest TEXT NOT NULL, actor TEXT NOT NULL,
        created_ms INTEGER NOT NULL, result TEXT, denied_tool TEXT, denied_detail TEXT, receipt_delivery TEXT, recovery_cursor INTEGER NOT NULL DEFAULT 0);
CREATE TABLE native_receipt_recovery_cursor(
        id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
INSERT INTO native_receipt_recovery_cursor VALUES(1,0);
CREATE TABLE native_denial_receipts(
        delivery_token TEXT PRIMARY KEY REFERENCES native_answer_attempts(delivery_token),
        denied_rowid INTEGER NOT NULL UNIQUE);
CREATE TABLE review_marks(run_id TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL, at_ms INTEGER NOT NULL, by TEXT NOT NULL, PRIMARY KEY(run_id, key));
CREATE TABLE devices(
          id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
          scope TEXT NOT NULL, paired_ms INTEGER NOT NULL, last_seen_ms INTEGER, last_addr TEXT,
          last_counter INTEGER NOT NULL DEFAULT 0, revoked_ms INTEGER, notifications TEXT, app TEXT);
CREATE TABLE remote_requests(
          device_id TEXT NOT NULL, request_id TEXT NOT NULL, method TEXT NOT NULL, reply TEXT,
          created_ms INTEGER NOT NULL, PRIMARY KEY(device_id, request_id));
CREATE TABLE account_groups(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
            position INTEGER NOT NULL, created_ms INTEGER NOT NULL);
INSERT INTO account_groups VALUES('personal','Personal',1,0,1795928878143);
INSERT INTO account_groups VALUES('g-644c7823','Work',1,1,1795928878293);
CREATE TABLE account_group_members(
            profile_id TEXT PRIMARY KEY, group_id TEXT NOT NULL);
CREATE TABLE task_started_on(
            task_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, group_name TEXT NOT NULL,
            profile_id TEXT NOT NULL, account TEXT NOT NULL);
INSERT INTO task_started_on VALUES('t-7be4928bc24a','personal','Personal','system-claude','Claude · Not signed in');
CREATE TABLE task_account_policy(
            task_id TEXT PRIMARY KEY, may_switch INTEGER NOT NULL, allowed_groups TEXT, allowed_accounts TEXT);
INSERT INTO task_account_policy VALUES('t-7be4928bc24a',0,'["personal"]',NULL);
INSERT INTO task_account_policy VALUES('t-0c708e9f78f1',0,NULL,NULL);
CREATE TABLE account_group_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO account_group_settings VALUES('overseer_use','["personal","g-644c7823"]');
CREATE TABLE account_state(
            profile_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE local_models_measured(tag TEXT NOT NULL, ctx INTEGER NOT NULL, bytes INTEGER NOT NULL, ollama_version TEXT, at INTEGER NOT NULL, PRIMARY KEY(tag, ctx));
CREATE TABLE local_loads(tag TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE continuity_waits(run_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL, reason TEXT NOT NULL,
           attempts INTEGER NOT NULL DEFAULT 0, started_ms INTEGER NOT NULL, next_ms INTEGER NOT NULL, note TEXT, scheduled_ms INTEGER NOT NULL DEFAULT 0);
CREATE TABLE continuity_handoffs(id INTEGER PRIMARY KEY AUTOINCREMENT, predecessor TEXT NOT NULL, successor TEXT NOT NULL, reason TEXT NOT NULL, at_ms INTEGER NOT NULL,
           stay INTEGER NOT NULL DEFAULT 0, offered_ms INTEGER);
CREATE TABLE continuity_recoveries(predecessor TEXT PRIMARY KEY, turn_id TEXT NOT NULL,
           process_generation INTEGER NOT NULL, target TEXT, decision TEXT NOT NULL,
           successor TEXT, created_ms INTEGER NOT NULL);
CREATE TABLE continuity_local_preparations(predecessor TEXT PRIMARY KEY,
           tag TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, updated_ms INTEGER NOT NULL);
CREATE TABLE continuity_way_back(task_id TEXT PRIMARY KEY, wait_ms INTEGER NOT NULL, left_local_ms INTEGER);
CREATE TABLE voice_requests(
                id TEXT PRIMARY KEY, ts INTEGER NOT NULL, words TEXT NOT NULL, via TEXT NOT NULL, target TEXT NOT NULL,
                state TEXT NOT NULL, proposal TEXT, answer TEXT, done TEXT, superseded_by TEXT, kind TEXT NOT NULL DEFAULT 'request');
CREATE TABLE overseer_trouble(run_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(run_id, kind, key));
CREATE TABLE limit_retries(run_id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL, ts INTEGER NOT NULL, by TEXT NOT NULL);
INSERT INTO sqlite_sequence VALUES('events',26);
INSERT INTO sqlite_sequence VALUES('overseer_messages',2);
CREATE TRIGGER auto_account_selection_immutable_update
              BEFORE UPDATE ON auto_account_selections BEGIN SELECT RAISE(ABORT,'immutable account selection'); END;
CREATE TRIGGER auto_account_selection_immutable_delete
              BEFORE DELETE ON auto_account_selections BEGIN SELECT RAISE(ABORT,'immutable account selection'); END;
CREATE TRIGGER auto_account_wait_immutable_update
              BEFORE UPDATE ON auto_account_waits BEGIN SELECT RAISE(ABORT,'immutable account waiting intent'); END;
CREATE TRIGGER auto_account_wait_immutable_delete
              BEFORE DELETE ON auto_account_waits BEGIN SELECT RAISE(ABORT,'immutable account waiting intent'); END;
CREATE TRIGGER swarm_account_selection_immutable_update
              BEFORE UPDATE ON swarm_account_selections BEGIN SELECT RAISE(ABORT,'immutable Swarm account selection'); END;
CREATE TRIGGER swarm_account_selection_immutable_delete
              BEFORE DELETE ON swarm_account_selections BEGIN SELECT RAISE(ABORT,'immutable Swarm account selection'); END;
CREATE TRIGGER swarm_account_task_immutable_update
              BEFORE UPDATE ON swarm_account_tasks BEGIN SELECT RAISE(ABORT,'immutable Swarm task authority'); END;
CREATE TRIGGER swarm_account_task_immutable_delete
              BEFORE DELETE ON swarm_account_tasks BEGIN SELECT RAISE(ABORT,'immutable Swarm task authority'); END;
CREATE TRIGGER agent_goal_queue_withdraw AFTER DELETE ON queued_messages
              BEGIN DELETE FROM agent_goal_queue WHERE queue_row=OLD.rowid; END;
CREATE TRIGGER auto_pool_claim_owner
            BEFORE INSERT ON auto_pool_claims BEGIN
              SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM auto_launch_intents
                  WHERE work_unit_id=NEW.work_unit_id)
                AND NOT EXISTS(SELECT 1 FROM auto_root_intents
                  WHERE work_unit_id=NEW.work_unit_id)
                AND NOT EXISTS(SELECT 1 FROM shared_booking_intents
                  WHERE work_unit_id=NEW.work_unit_id)
              THEN RAISE(ABORT,'automatic pool claim has no launch intent') END;
            END;
CREATE TRIGGER broker_swarm_received AFTER INSERT ON swarm_messages BEGIN
          INSERT OR IGNORE INTO broker_envelopes(id,origin,scope,message_id,sender,recipient,kind,phase,
            received_ms,delivered_ms,applied_ms)
          VALUES('swarm/'||NEW.run_id||'/'||NEW.message_id,'swarm',NEW.run_id,NEW.message_id,NEW.sender,
            NEW.recipient,NEW.kind,
            CASE WHEN NEW.phase IN ('delivered','applied') THEN NEW.phase ELSE 'queued' END,
            NEW.created_ms,
            CASE WHEN NEW.phase IN ('delivered','applied') THEN NEW.created_ms END,
            CASE WHEN NEW.phase='applied' THEN NEW.created_ms END);
        END;
CREATE TRIGGER broker_swarm_phase AFTER UPDATE OF phase ON swarm_messages
          WHEN NEW.phase IS NOT OLD.phase AND NEW.phase IN ('queued','delivered','applied') BEGIN
          UPDATE broker_envelopes SET phase=NEW.phase,
            delivered_ms=COALESCE(delivered_ms, CASE WHEN NEW.phase IN ('delivered','applied') THEN NEW.updated_ms END),
            applied_ms=COALESCE(applied_ms, CASE WHEN NEW.phase='applied' THEN NEW.updated_ms END)
          WHERE id='swarm/'||NEW.run_id||'/'||NEW.message_id;
        END;
CREATE TRIGGER broker_agent_received AFTER INSERT ON agent_messages BEGIN
          INSERT OR IGNORE INTO broker_envelopes(id,origin,scope,message_id,sender,recipient,kind,phase,received_ms)
          VALUES('agent/'||NEW.id,'agent',NEW.run_id,NEW.id,NEW.run_id,'overseer',NEW.kind,'queued',NEW.ts);
        END;
CREATE TRIGGER broker_agent_answered AFTER UPDATE OF answer ON agent_messages
          WHEN NEW.answer IS NOT NULL AND OLD.answer IS NULL BEGIN
          UPDATE broker_envelopes SET phase='applied',
            delivered_ms=COALESCE(delivered_ms, NEW.answered_ms), applied_ms=NEW.answered_ms
          WHERE id='agent/'||NEW.id AND phase IN ('queued','delivered');
        END;
CREATE TRIGGER broker_reports_taken AFTER INSERT ON overseer_turns BEGIN
          UPDATE broker_envelopes SET phase='applied', applied_ms=NEW.ts
          WHERE origin='agent' AND kind='report' AND phase='delivered' AND delivered_ms<=NEW.ts;
        END;
CREATE UNIQUE INDEX runs_native ON runs(parent_run_id, native_id) WHERE parent_run_id IS NOT NULL;
CREATE INDEX runs_recent_completion ON runs(status, ended_ms);
CREATE INDEX events_run ON events(run_id, seq);
CREATE INDEX events_health_recent ON events(kind, ts);
CREATE INDEX auto_measurements_observed ON auto_measurements(observed_ms);
CREATE INDEX auto_daily_last_observed ON auto_daily_aggregates(last_observed_ms);
CREATE INDEX auto_quota_observed ON auto_quota_observations(observed_ms);
CREATE INDEX auto_selection_runs_task ON runs(task_id);
CREATE INDEX auto_thread_usage_observed ON auto_thread_usage_observations(observed_ms);
CREATE INDEX auto_pool_claims_active
              ON auto_pool_claims(pool_id,state);
CREATE INDEX shared_booking_windows_pool
              ON shared_booking_windows(pool_id,window_key);
CREATE INDEX conflicts_key ON conflicts(key, state);
CREATE INDEX mod_artifact_references_live ON mod_artifact_references(fingerprint,state);
CREATE INDEX mod_artifact_references_outstanding ON mod_artifact_references(state) WHERE state!='released';
CREATE INDEX mod_raw_results_run ON mod_raw_results(run_id,turn_id,created_ms);
CREATE INDEX mod_hook_calls_run ON mod_hook_calls(run_id,seq);
CREATE INDEX shared_booking_writer
            ON shared_booking_intents(workspace_path,writer_held);
CREATE UNIQUE INDEX shared_booking_run
            ON shared_booking_intents(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX auto_quota_pool_observed
            ON auto_quota_observations(pool_id,observed_ms);
CREATE INDEX shared_booking_unmeasured_since
            ON shared_booking_intents(settled_ms,work_unit_id)
            WHERE draw_source='whole_account' AND settled_ms IS NOT NULL
                AND outcome IS NOT 'not_started';
CREATE INDEX swarm_benefit_outcomes_run
          ON swarm_benefit_attempt_outcomes(run_id,revision,wave);
CREATE INDEX swarm_jobs_page ON swarm_jobs(run_id,id);
CREATE INDEX swarm_jobs_status_page ON swarm_jobs(run_id,status,id);
CREATE INDEX swarm_attempts_job ON swarm_attempts(run_id,job_id);
CREATE INDEX swarm_inbox ON swarm_messages(run_id,recipient,seq);
CREATE INDEX swarm_operation_run ON swarm_operation_order(run_id,seq);
CREATE INDEX swarm_claims_active ON swarm_claims(resource,status);
CREATE INDEX swarm_observations_resource
          ON swarm_resource_observations(resource);
CREATE INDEX swarm_contamination_attempt
          ON swarm_resource_contamination(run_id,job_id,attempt_id);
CREATE INDEX swarm_conflicts_by_status
          ON swarm_conflicts(run_id,status);
CREATE UNIQUE INDEX swarm_one_director_turn
          ON swarm_director_turns(run_id) WHERE status='active';
CREATE INDEX swarm_admissions_attempt ON swarm_admissions(attempt_id);
CREATE INDEX swarm_reservations_pool ON swarm_reservations(pool_id,window_id,status);
CREATE INDEX swarm_effects_job ON swarm_effects(run_id,job_id,outcome);
CREATE UNIQUE INDEX swarm_effects_operation
          ON swarm_effects(run_id,operation_sha256);
CREATE UNIQUE INDEX swarm_session_reuse_once ON swarm_session_reuse(from_attempt);
CREATE UNIQUE INDEX swarm_active_category
          ON swarm_runs(category_key)
          WHERE status IN ('planning','running','paused','stalled','draining','stopping');
CREATE INDEX broker_envelopes_scope ON broker_envelopes(origin, scope, received_ms);
CREATE INDEX native_pending_owner ON native_pending_requests(process_run_id,generation,arrival_seq);
CREATE INDEX native_attempt_recovery ON native_answer_attempts(receipt_delivery,recovery_cursor,created_ms,delivery_token);
CREATE INDEX remote_requests_age ON remote_requests(created_ms);
CREATE INDEX voice_requests_ts ON voice_requests(ts);
COMMIT;
