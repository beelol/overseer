//! Source-only Task3 baseline. Use `task3_projection::task3_` for exactly ten cases.
//! These exercise existing daemon/native transport, not rendered client surfaces.
use super::*;

fn frozen(name: &str) -> Value {
    let all: Vec<Value> = serde_json::from_str(include_str!(
        "../../../fixtures/transcripts/ac274/native-vectors.json"
    )).unwrap();
    all.into_iter().find(|v| v["name"] == name).unwrap()
}
fn start(mut v: Value) -> (Script, Value) {
    let harness = v["harness"].as_str().unwrap().to_string();
    let frame = &mut v["request"];
    if frame["params"].is_object() {
        if frame["params"].get("conversationId").is_some() { frame["params"]["conversationId"] = json!("$THREAD"); }
        else { frame["params"]["threadId"] = json!("$THREAD"); }
        if frame["params"]["turnId"].is_string() { frame["params"]["turnId"] = json!("$TURN"); }
    }
    let s = Script::start(&harness,
        if harness == "claude" { "2.1.288" } else { "codex-cli 0.158.0" },
        vec![emit(frame.clone()), mark(ONE)]);
    s.marker(ONE, 1);
    let items = s.requests();
    assert_eq!(items.len(), 1, "setup: exact native vector became one pending item");
    assert_identity(&items[0], &s.run());
    (s, v)
}
fn choices(item: &Value) -> &Vec<Value> {
    let choices = item["choices"].as_array().expect("owner-visible typed choices");
    for choice in choices {
        assert!(choice["key"].as_str().is_some_and(|s| s.starts_with("choice-")),
            "opaque choice identity, not a label/native decision: {choice}");
        assert!(choice["label"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(choice["effect"].is_string());
        assert!(choice.get("decision").is_none() && choice.get("updatedPermissions").is_none());
    }
    choices
}
fn choice<'a>(item: &'a Value, effect: &str) -> &'a Value {
    let matches: Vec<_> = choices(item).iter().filter(|c| c["effect"] == effect).collect();
    assert_eq!(matches.len(), 1, "exactly one offered {effect} choice: {item}");
    matches[0]
}
fn params(s: &Script, item: &Value, answer: Value) -> Value {
    json!({"run_id":s.run(), "request_key":item["key"], "revision":item["revision"], "answer":answer})
}
fn answer(s: &Script, item: &Value, offered: &Value, fields: Option<Value>) -> Value {
    s.no_protected_action();
    assert!(replies(s).is_empty(), "no native reply before explicit typed answer");
    let mut a = json!({"kind":"choice", "choice_key":offered["key"]});
    if let Some(fields) = fields { a["fields"] = fields; }
    s.daemon.call("run.request.answer", params(s, item, a))
}
fn replies(s: &Script) -> Vec<Value> {
    if s.daemon.run(&s.run())["harness"] == "claude" {
        std::fs::read_dir(s.scratch.path().join("stdin")).unwrap().flatten()
            .flat_map(|e| std::fs::read_to_string(e.path()).unwrap_or_default().lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .filter(|v| v["type"] == "control_response").collect::<Vec<_>>()).collect()
    } else {
        std::fs::read_to_string(ws_path(&s.daemon, &s.created).join("native-pending-answers.jsonl"))
            .unwrap_or_default().lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }
}
fn wait_reply(s: &Script) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let r = replies(s);
        if !r.is_empty() { return r; }
        assert!(Instant::now() < deadline, "setup: fixture did not observe native response");
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn rpc(s: &Script, p: Value) -> Value {
    rpc_method(s, "run.request.answer", p)
}
fn rpc_method(s: &Script, method: &str, p: Value) -> Value {
    let mut conn = UnixStream::connect(s.daemon.socket()).unwrap();
    conn.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    conn.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
    writeln!(conn, "{}", json!({"id":1,"method":method,"params":p})).unwrap();
    let mut line = String::new();
    BufReader::new(conn).read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

#[test]
fn task3_compound_command_choices_select_exact_native_policy() {
    for (name, scope) in [
        ("offered_execpolicy", json!({"kind":"execpolicy", "argv":["printf","fixture"]})),
        ("offered_networkpolicy", json!({"kind":"network_policy", "host":"site-a.test", "action":"allow"})),
    ] {
        let (s, v) = start(frozen(name));
        let item = s.requests()[0].clone();
        let offered = choice(&item, "policy_amendment");
        assert_eq!(offered["scope"], scope, "entire actual offered policy, no inferred grant lifetime");
        assert_eq!(choices(&item).len(), 2, "only amendment and native-offered decline");
        assert_eq!(choice(&item, "deny")["scope"], Value::Null);
        assert_eq!(answer(&s, &item, offered, None)["delivery"], "written");
        assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
        s.no_protected_action();
    }
}

#[test]
fn task3_permissions_summary_retains_denies_and_whole_offered_scope() {
    let (s, v) = start(frozen("permissions_turn"));
    let item = s.requests()[0].clone();
    let summary = json!({"entries":[
        {"kind":"path","target":"/fixture/work","access":"write"},
        {"kind":"path","target":"/fixture/work/private","access":"deny"},
        {"kind":"glob_pattern","target":"/fixture/work/*.txt","access":"read"},
        {"kind":"special","target":"project_roots/assets","access":"read"}
    ], "legacy_read":["/fixture/read"], "legacy_write":["/fixture/work"],
       "glob_scan_max_depth":3, "network_enabled":true});
    assert_eq!(item["requested_scope"], summary, "summaries cannot remove denies or legacy authority");
    let offered = choice(&item, "allow_once");
    assert_eq!(offered["scope"]["lifetime"], "turn");
    assert_eq!(offered["scope"]["permissions"], summary);
    assert_eq!(answer(&s, &item, offered, None)["delivery"], "written");
    assert_eq!(wait_reply(&s), vec![json!({"id":7,"result":{
        "permissions":v["request"]["params"]["permissions"],"scope":"turn"}})]);
    s.no_protected_action();
}

#[test]
fn task3_question_fields_preserve_other_multiselect_and_private_native_mapping() {
    for name in ["codex_question_other", "claude_question_text", "codex_question_id"] {
        let mut v = frozen(name);
        if name == "codex_question_id" {
            v["request"]["params"]["questions"][0]["question"] = json!("Enter password");
            v["request"]["params"]["questions"][0]["isSecret"] = json!(false);
        }
        let (s, v) = start(v);
        let item = s.requests()[0].clone();
        assert_eq!(item["input"]["kind"], "questions");
        let fields = item["input"]["fields"].as_array().unwrap();
        assert_eq!(fields.len(), 1);
        let f = &fields[0];
        assert_eq!(f["key"], "field-0");
        assert_eq!(f["label"], if name == "codex_question_id" { "Enter password" } else { "Which option?" });
        assert_eq!(f["header"], "Choice");
        assert_eq!(f["multiple"], name == "claude_question_text");
        // Claude Code's AskUserQuestion always takes "Other" (free text) besides its options.
        assert_eq!(f["allow_other"], name == "codex_question_other" || name == "claude_question_text");
        assert_eq!(f["secret_input"], name == "codex_question_other", "native flag, not guessed label");
        let options = f["options"].as_array().unwrap();
        assert!(options.iter().all(|o| o["key"].as_str().is_some_and(|k| k.starts_with("option-"))));
        let selected = if name == "claude_question_text" {
            json!({"field-0":{"options":options.iter().map(|o|o["key"].clone()).collect::<Vec<_>>()}})
        } else if name == "codex_question_other" { json!({"field-0":{"other":"Owner custom choice"}}) }
        else { json!({"field-0":{"options":[options[0]["key"]]}}) };
        assert_eq!(answer(&s, &item, choice(&item,"submit"), Some(selected))["delivery"], "written");
        assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
        assert!(!s.collection().to_string().contains("Owner custom choice"), "answers are not projected");
        s.no_protected_action();
    }
}

#[test]
fn task3_native_denial_storage_redacts_private_tool_input() {
    let secret = "sk-abcdefghijklmnopqrstuv";
    let mut v = frozen("claude_deny");
    v["request"]["request"]["input"]["file_path"] =
        json!(format!("/fixture/{secret}/private.txt"));
    let (s, v) = start(v);
    let item = s.requests()[0].clone();
    assert_eq!(
        s.daemon.call("run.request.answer", params(&s, &item, v["answer"].clone()))["delivery"],
        "written"
    );
    assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
    let db = rusqlite::Connection::open(s.daemon.home.path().join("overseer.sqlite")).unwrap();
    let stored: Vec<String> = db
        .prepare("SELECT denied_detail FROM native_answer_attempts WHERE denied_detail IS NOT NULL UNION ALL SELECT detail FROM denied_permissions")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert!(!stored.is_empty());
    assert!(stored.iter().all(|value| !value.contains(secret)), "secret persisted in denial rows: {stored:?}");
    assert!(stored.iter().all(|value| value.contains("[redacted]")), "redaction marker missing: {stored:?}");
    s.no_protected_action();
}

#[test]
fn task3_form_fields_use_opaque_keys_and_no_schema_default_or_answer_echo() {
    for name in ["codex_form_accept", "claude_form_accept"] {
        let mut v = frozen(name);
        let params = if name.starts_with("codex") { &mut v["request"]["params"] } else { &mut v["request"]["request"] };
        let schema_key = if name.starts_with("codex") { "requestedSchema" } else { "requested_schema" };
        // Existing finite schema, not a model-defined secret classification.
        params[schema_key]["properties"]["label"]["title"] = json!("Owner label");
        let (s, _) = start(v.clone());
        let item = s.requests()[0].clone();
        assert_eq!(item["input"]["kind"], "form");
        let fields = item["input"]["fields"].as_array().unwrap();
        assert_eq!(fields.len(), v["request"][if name.starts_with("codex") {"params"} else {"request"}][schema_key]["properties"].as_object().unwrap().len());
        assert!(fields.iter().all(|f| f["key"].as_str().is_some_and(|k| k.starts_with("field-"))));
        assert!(fields.iter().all(|f| f.get("default").is_none()));
        let mut values = serde_json::Map::new();
        let content = &v["answer"]["content"];
        for field in fields {
            let label = field["label"].as_str().unwrap();
            let native = if label == "Owner label" { "label" } else { label };
            if let Some(value) = content.get(native) {
                values.insert(field["key"].as_str().unwrap().to_string(), value.clone());
            }
        }
        assert_eq!(answer(&s, &item, choice(&item,"submit"), Some(Value::Object(values)))["delivery"], "written");
        assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
        assert!(s.requests()[0]["input"]["fields"].as_array().unwrap().iter().all(|f| f.get("value").is_none()));
        s.no_protected_action();
    }
}

#[test]
fn task3_native_veto_default_and_capability_attribution_survive_projection() {
    let (s, _) = start(frozen("claude_native_veto"));
    let item = s.requests()[0].clone();
    assert_eq!(item["default_to_no"], true);
    assert_eq!(item["suppress_always"], true);
    assert_eq!(item["capability"]["name"], "Write");
    assert_eq!(item["capability"]["kind"], "browser");
    assert_eq!(item["capability"]["server"], "browser-fixture");
    assert_eq!(item["target"], "/fixture/work/a.txt");
    let mut effects: Vec<_> = choices(&item).iter().map(|c|c["effect"].as_str().unwrap()).collect();
    effects.sort();
    assert_eq!(effects, vec!["allow_once","deny"], "native veto forbids all persistent offers");
    assert!(item.get("selected_choice").is_none(), "default-to-no never preselects Allow");
    assert!(replies(&s).is_empty());
    s.no_protected_action();
}

#[test]
fn task3_external_variants_without_a_qualified_url_offer_only_negative_choices() {
    for name in ["codex_elicitation_openai_form_decline", "codex_elicitation_openaiForm_decline",
        "codex_elicitation_openai_userVerification_decline"] {
        let mut v = frozen(name);
        let params = if v["harness"] == "claude" { &mut v["request"]["request"] } else { &mut v["request"]["params"] };
        if params.get("url").is_some() { params["url"] = json!("https://site-a.test/authorize"); }
        let (s, v) = start(v);
        let item = s.requests()[0].clone();
        assert_eq!(item["reason_code"], "external_authority_unqualified");
        assert!(item.get("external_step").is_none());
        let mut effects: Vec<_> = choices(&item).iter().map(|c|c["effect"].as_str().unwrap()).collect();
        effects.sort();
        assert_eq!(effects, vec!["cancel","deny"], "these frozen native vectors qualify only negative responses");
        assert_eq!(answer(&s, &item, choice(&item,"deny"), None)["delivery"], "written");
        assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
        s.no_protected_action();
    }
}

#[test]
fn task3_url_elicitation_opens_exact_private_step_without_answering_or_exposing_it() {
    for name in ["codex_elicitation_url_decline", "claude_elicitation_url_decline"] {
        let mut v = frozen(name);
        let params = if v["harness"] == "claude" { &mut v["request"]["request"] } else { &mut v["request"]["params"] };
        let private = "https://user:fixture@site-a.test/authorize?token=fixtureOpaquePrivate63827#private";
        params["url"] = json!(private);
        let (s, v) = start(v);
        let item = s.requests()[0].clone();
        assert_eq!(item["reason_code"], "external_authority_required");
        assert_eq!(item["external_step"], json!({"kind":"url","label":"Open required step","site":"site-a.test"}));
        let public = s.collection().to_string();
        assert!(!public.contains(PRIVATE) && !public.contains("user:fixture") && !public.contains("#private") && !public.contains("fixtureOpaquePrivate63827"));
        let opened = s.daemon.call("run.request.external", json!({"run_id":s.run(),"request_key":item["key"],"revision":item["revision"]}));
        assert_eq!(opened, json!({"request_key":item["key"],"revision":item["revision"],"url":private}));
        assert!(replies(&s).is_empty(), "opening never sends a native answer");
        assert_eq!(s.requests(), vec![item.clone()], "opening leaves the request pending");
        let stale = rpc_method(&s, "run.request.external", json!({"run_id":s.run(),"request_key":item["key"],"revision":item["revision"].as_i64().unwrap()+1}));
        assert_eq!(stale["error"]["code"], "stale_request");
        let other = rpc_method(&s, "run.request.external", json!({"run_id":"another-run","request_key":item["key"],"revision":item["revision"]}));
        assert_eq!(other["error"]["code"], "stale_request");
        assert_eq!(answer(&s, &item, choice(&item,"deny"), None)["delivery"], "written");
        assert_eq!(wait_reply(&s), vec![v["response"].clone()]);
        let resolved = rpc_method(&s, "run.request.external", json!({"run_id":s.run(),"request_key":item["key"],"revision":item["revision"]}));
        assert_eq!(resolved["error"]["code"], "request_resolved");
        s.no_protected_action();
    }
}

#[test]
fn task3_non_web_url_elicitation_never_becomes_an_openable_step() {
    let mut v = frozen("codex_elicitation_url_decline");
    v["request"]["params"]["url"] = json!("javascript:fixture-private");
    let (s, _) = start(v);
    let item = s.requests()[0].clone();
    assert_eq!(item["reason_code"], "external_authority_unqualified");
    assert!(item.get("external_step").is_none());
    let refused = rpc_method(&s, "run.request.external", json!({"run_id":s.run(),"request_key":item["key"],"revision":item["revision"]}));
    assert_eq!(refused["error"]["code"], "external_unavailable");
    assert!(replies(&s).is_empty());
    s.no_protected_action();
}

#[test]
fn task3_projection_limits_refuse_actionable_truncation() {
    for options in [false,true] {
        let mut v = frozen("codex_question_id");
        let base = v["request"]["params"]["questions"][0].clone();
        if options {
            v["request"]["params"]["questions"][0]["options"] = json!((0..65).map(|n|
                json!({"label":format!("Offer {n}"),"description":"bounded"})).collect::<Vec<_>>());
        } else {
            v["request"]["params"]["questions"] = json!((0..65).map(|n| {
                let mut q = base.clone(); q["id"] = json!(format!("question-{n}")); q
            }).collect::<Vec<_>>());
        }
        let (s, _) = start(v);
        let item = s.requests()[0].clone();
        assert_eq!(item["reason_code"], "projection_limit");
        assert!(choices(&item).is_empty(), "questions codec has no negative decision fallback to invent");
        assert!(item.get("input").is_none(), "not a truncated actionable form");
        assert!(serde_json::to_vec(&item).unwrap().len() <= 64*1024);
        assert!(replies(&s).is_empty()); s.no_protected_action();
    }
}

#[test]
fn task3_legacy_and_file_choices_keep_exact_method_specific_wire() {
    for (name,effect) in [("legacy_execCommandApproval_cancel","cancel"),
        ("legacy_applyPatchApproval_session","allow_session"),("file_decline","deny"),("file_acceptForSession","allow_session")] {
        let (s, v) = start(frozen(name)); let item = s.requests()[0].clone();
        s.no_protected_action();
        assert!(replies(&s).is_empty(), "no native reply before explicit choice: {name}");
        assert_eq!(answer(&s,&item,choice(&item,effect),None)["delivery"], "written");
        assert_eq!(wait_reply(&s),vec![v["response"].clone()]);
        if effect == "allow_session" {
            // The synthetic Codex harness deliberately witnesses an approved
            // response by writing this marker; it does not run a provider/shell.
            let marker = ws_path(&s.daemon, &s.created).join("protected-action.txt");
            let deadline = Instant::now() + Duration::from_secs(10);
            while !marker.exists() {
                assert!(Instant::now() < deadline, "approved native fixture marker missing: {name}");
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(std::fs::read_to_string(marker).unwrap(), "native approval received\n");
            assert!(!s.repo.join("protected-action.txt").exists(), "effect stays in owned fixture workspace");
        } else {
            s.no_protected_action();
        }
    }
}

#[test]
fn task3_unknown_and_stale_surface_choices_refuse_without_native_bytes() {
    let (s, _) = start(frozen("command_command_accept")); let item = s.requests()[0].clone();
    let unknown = params(&s,&item,json!({"kind":"choice","choice_key":"choice-not-offered"}));
    assert_eq!(rpc(&s,unknown)["error"]["code"],"invalid_answer");
    let mut stale = params(&s,&item,json!({"kind":"choice","choice_key":"choice-not-offered"}));
    stale["revision"] = json!(item["revision"].as_i64().unwrap()+1);
    assert_eq!(rpc(&s,stale)["error"]["code"],"stale_request");
    assert_eq!(s.requests(),vec![item]); assert!(replies(&s).is_empty()); s.no_protected_action();
}

#[test]
fn task3_overlimit_permission_scope_keeps_only_codec_qualified_empty_denial() {
    let mut v = frozen("permissions_turn");
    let mut entries: Vec<Value> = (0..64).map(|n| json!({"path":{"type":"path", "path":format!("/fixture/read/{n}")},"access":"read"})).collect();
    entries.push(json!({"path":{"type":"path","path":"/fixture/private-last"},"access":"deny"}));
    v["request"]["params"]["permissions"]["fileSystem"]["entries"] = json!(entries);
    let (s, _) = start(v); let item = s.requests()[0].clone();
    assert_eq!(item["reason_code"],"projection_limit");
    assert_eq!(choices(&item).len(),1,"cannot show an Allow offer that truncates its final deny");
    let deny = choice(&item,"deny");
    assert_eq!(answer(&s,&item,deny,None)["delivery"],"written");
    assert_eq!(wait_reply(&s),vec![json!({"id":7,"result":{"permissions":{},"scope":"turn"}})]);
    s.no_protected_action();
}
