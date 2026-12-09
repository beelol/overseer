//! Bounded owner display and opaque selectors derived from one private offer.
//! No native IDs, schema property IDs, defaults or answer values are serialized.
use super::*;
use std::collections::BTreeMap;

const COLLECTION: usize = 64;
const DISPLAY: usize = 2000;
const BYTES: usize = 64 * 1024;
const DEPTH: usize = 16;
/// The longest command or plan a tool request's card shows, in characters.
const PREVIEW: usize = 6000;

type ProjectionResult<T> = std::result::Result<T, &'static str>;
struct Offer {
    public: Value,
    answer: Value,
}
#[derive(Default)]
struct Model {
    offers: Vec<Offer>,
    input: Option<Value>,
    scope: Option<Value>,
    external_step: Option<Value>,
}
fn params(request: &NativeRequest) -> &Value {
    let envelope = request.envelope();
    if envelope.get("request").is_some() {
        &envelope["request"]
    } else {
        &envelope["params"]
    }
}
fn claude(request: &NativeRequest) -> bool {
    request.envelope().get("request").is_some()
}
fn capability(request: &NativeRequest) -> ProjectionResult<Value> {
    let p = params(request);
    let identity = |s: &str| -> ProjectionResult<String> {
        if s.is_empty() {
            return Err("projection_unrenderable");
        }
        authority(s)
    };
    let name = p["tool_name"]
        .as_str()
        .unwrap_or(super::family(request.family()));
    let mut shown = json!({"name":identity(name)?});
    for (native, key) in [
        ("tool_kind", "kind"),
        ("mcp_server", "server"),
        ("serverName", "server"),
        ("mcp_server_name", "server"),
    ] {
        if let Some(value) = p.get(native).filter(|v| !v.is_null()) {
            let value = identity(value.as_str().ok_or("projection_unrenderable")?)?;
            if shown.get(key).is_some_and(|old| old != &json!(value)) {
                return Err("projection_unrenderable");
            }
            shown[key] = json!(value);
        }
    }
    Ok(shown)
}

fn text(s: &str) -> ProjectionResult<String> {
    if s.chars().count() > DISPLAY {
        return Err("projection_limit");
    }
    Ok(crate::redact::redact(
        &s.chars()
            .filter(|c| {
                !c.is_control() && !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            .collect::<String>(),
    ))
}
// Authority cannot become a different-looking actionable offer through truncation,
// display-control stripping or credential redaction. Preserve only negative actions.
fn authority(s: &str) -> ProjectionResult<String> {
    let shown = text(s)?;
    if shown != s {
        return Err("projection_unrenderable");
    }
    Ok(shown)
}
fn external_site(raw: &str) -> ProjectionResult<String> {
    let rest = raw.strip_prefix("https://").or_else(|| raw.strip_prefix("http://")).ok_or("external_authority_unqualified")?;
    let authority_part = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let site = authority_part.rsplit('@').next().unwrap_or_default();
    if site.is_empty() || site.len() > 255 || site.chars().any(char::is_control) { return Err("external_authority_unqualified"); }
    authority(site)
}
fn strings(v: &Value) -> ProjectionResult<Value> {
    if v.is_null() {
        return Ok(json!([]));
    }
    let a = v.as_array().ok_or("projection_unrenderable")?;
    if a.len() > COLLECTION {
        return Err("projection_limit");
    }
    a.iter()
        .map(|s| authority(s.as_str().ok_or("projection_unrenderable")?).map(Value::String))
        .collect::<ProjectionResult<Vec<_>>>()
        .map(Value::Array)
}
fn qualified(request: &NativeRequest, answer: &Value) -> bool {
    serde_json::from_value::<native_requests::Answer>(answer.clone())
        .ok()
        .is_some_and(|a| native_requests::encode(request, request.context(), &a).is_ok())
}
fn add(
    model: &mut Model,
    request: &NativeRequest,
    effect: &str,
    label: &str,
    scope: Value,
    answer: Value,
) {
    if qualified(request, &answer) {
        unchecked_add(model, effect, label, scope, answer);
    }
}
fn unchecked_add(model: &mut Model, effect: &str, label: &str, scope: Value, answer: Value) {
    let mut public =
        json!({"key":format!("choice-{}",model.offers.len()),"effect":effect,"label":label});
    if !scope.is_null() {
        public["scope"] = scope;
    }
    model.offers.push(Offer { public, answer });
}
fn negative(request: &NativeRequest) -> Model {
    let mut m = Model::default();
    match request.family() {
        Family::LegacyCommand | Family::LegacyFile => add(
            &mut m,
            request,
            "cancel",
            "Cancel",
            Value::Null,
            json!({"kind":"decision","decision":"abort"}),
        ),
        Family::Command | Family::File => {
            for (effect, decision) in [("deny", "decline"), ("cancel", "cancel")] {
                add(
                    &mut m,
                    request,
                    effect,
                    if effect == "deny" {
                        "Decline"
                    } else {
                        "Cancel"
                    },
                    Value::Null,
                    json!({"kind":"decision","decision":decision}),
                );
            }
        }
        Family::Permissions => add(
            &mut m,
            request,
            "deny",
            "Decline",
            Value::Null,
            json!({"kind":"permissions","permissions":{},"scope":"turn"}),
        ),
        Family::Tool => add(
            &mut m,
            request,
            "deny",
            if plan_request(request) { "Keep planning" } else { "Decline" },
            Value::Null,
            json!({"kind":"tool","allow":false}),
        ),
        Family::Form | Family::ExternalForm | Family::Url | Family::Verification => {
            for (effect, action) in [("deny", "decline"), ("cancel", "cancel")] {
                add(
                    &mut m,
                    request,
                    effect,
                    if effect == "deny" {
                        "Decline"
                    } else {
                        "Cancel"
                    },
                    Value::Null,
                    json!({"kind":"elicitation","action":action}),
                );
            }
        }
        Family::Questions => {} // This native family has no invented deny/cancel reply.
    }
    m
}
fn permissions(v: &Value) -> ProjectionResult<Value> {
    let fs = &v["fileSystem"];
    let source = fs["entries"].as_array();
    if source.is_some_and(|a| a.len() > COLLECTION) {
        return Err("projection_limit");
    }
    let mut entries = Vec::new();
    for e in source.into_iter().flatten() {
        let p = &e["path"];
        let kind = p["type"].as_str().ok_or("projection_unrenderable")?;
        let target = match kind {
            "path" => authority(p["path"].as_str().ok_or("projection_unrenderable")?)?,
            "glob_pattern" => authority(p["pattern"].as_str().ok_or("projection_unrenderable")?)?,
            "special" => {
                let k = authority(
                    p["value"]["kind"]
                        .as_str()
                        .ok_or("projection_unrenderable")?,
                )?;
                if let Some(sub) = p["value"]["subpath"].as_str() {
                    format!("{k}/{}", authority(sub)?)
                } else {
                    k
                }
            }
            _ => return Err("projection_unrenderable"),
        };
        entries.push(json!({"kind":kind,"target":target,"access":e["access"]}));
    }
    Ok(
        json!({"entries":entries,"legacy_read":strings(&fs["read"])? ,"legacy_write":strings(&fs["write"])? ,"glob_scan_max_depth":fs["globScanMaxDepth"],"network_enabled":v["network"]["enabled"]}),
    )
}
fn decisions(request: &NativeRequest, m: &mut Model) -> ProjectionResult<()> {
    let p = params(request);
    let defaults = if matches!(request.family(), Family::LegacyCommand | Family::LegacyFile) {
        json!(["approved", "approved_for_session", "abort"])
    } else {
        json!(["accept", "acceptForSession", "decline", "cancel"])
    };
    let decisions = p
        .get("availableDecisions")
        .filter(|v| !v.is_null())
        .unwrap_or(&defaults)
        .as_array()
        .ok_or("projection_unrenderable")?;
    if decisions.len() > COLLECTION {
        return Err("projection_limit");
    }
    // Positive command choices require the complete original command to be visible.
    if let Some(command) = p["command"].as_str() {
        authority(command)?;
    }
    for decision in decisions {
        let (effect, label, scope) = match decision.as_str() {
            Some("approved" | "accept") => ("allow_once", "Allow once", json!({"lifetime":"once"})),
            Some("approved_for_session" | "acceptForSession") => (
                "allow_session",
                "Allow for this native session",
                json!({"lifetime":"session"}),
            ),
            Some("decline") => ("deny", "Decline", Value::Null),
            Some("abort" | "cancel") => ("cancel", "Cancel", Value::Null),
            _ if decision.get("acceptWithExecpolicyAmendment").is_some() => (
                "policy_amendment",
                "Allow with offered command policy",
                json!({"kind":"execpolicy","argv":strings(&decision["acceptWithExecpolicyAmendment"]["execpolicy_amendment"])?}),
            ),
            _ if decision.get("applyNetworkPolicyAmendment").is_some() => {
                let policy = &decision["applyNetworkPolicyAmendment"]["network_policy_amendment"];
                (
                    "policy_amendment",
                    "Apply offered network policy",
                    json!({"kind":"network_policy","host":authority(policy["host"].as_str().ok_or("projection_unrenderable")?)?,"action":policy["action"]}),
                )
            }
            _ => return Err("projection_unrenderable"),
        };
        add(
            m,
            request,
            effect,
            label,
            scope,
            json!({"kind":"decision","decision":decision}),
        );
    }
    Ok(())
}
fn questions(request: &NativeRequest) -> ProjectionResult<Value> {
    let p = params(request);
    let q = if claude(request) {
        &p["input"]["questions"]
    } else {
        &p["questions"]
    };
    let q = q.as_array().ok_or("projection_unrenderable")?;
    if q.len() > COLLECTION {
        return Err("projection_limit");
    }
    let mut fields = Vec::new();
    for (n, q) in q.iter().enumerate() {
        let options = q["options"].as_array();
        if options.is_some_and(|o| o.len() > COLLECTION) {
            return Err("projection_limit");
        }
        let mut projected = Vec::new();
        for (n, o) in options.into_iter().flatten().enumerate() {
            projected.push(json!({"key":format!("option-{n}"),"label":text(o["label"].as_str().ok_or("projection_unrenderable")?)?,"description":text(o["description"].as_str().unwrap_or(""))?}));
        }
        // Claude Code's AskUserQuestion always takes "Other" (free text) besides its options.
        fields.push(json!({"key":format!("field-{n}"),"label":text(q["question"].as_str().unwrap_or(""))?,"header":text(q["header"].as_str().unwrap_or(""))?,"type":"string","required":true,"multiple":claude(request)&&q["multiSelect"]==true,"allow_other":claude(request)||q["isOther"]==true||q["options"].is_null(),"secret_input":q["isSecret"]==true,"options":projected}));
    }
    Ok(json!({"kind":"questions","fields":fields}))
}
fn form_node(
    s: &Value,
    key: &str,
    label: &str,
    required: bool,
    depth: usize,
    nodes: &mut usize,
) -> ProjectionResult<Value> {
    *nodes += 1;
    if depth > DEPTH || *nodes > 1024 {
        return Err("projection_limit");
    }
    let o = s.as_object().ok_or("projection_unrenderable")?;
    let typ = s["type"].as_str().ok_or("projection_unrenderable")?;
    // No arbitrary-name editor is implemented. A native schema that explicitly
    // permits additional keys cannot become a ready restricted-properties form.
    if o.get("additionalProperties")
        .is_some_and(|v| v != &json!(false))
    {
        return Err("projection_unrenderable");
    }
    let mut node = json!({"key":key,"label":text(s["title"].as_str().unwrap_or(label))?,"description":text(s["description"].as_str().unwrap_or(""))?,"type":typ,"required":required,"secret_input":false});
    for bound in [
        "minLength",
        "maxLength",
        "minimum",
        "maximum",
        "minItems",
        "maxItems",
    ] {
        if let Some(v) = o.get(bound) {
            node[bound] = v.clone();
        }
    }
    if let Some(values) = s["enum"].as_array() {
        if values.len() > COLLECTION {
            return Err("projection_limit");
        }
        let mut options = Vec::new();
        for (n, v) in values.iter().enumerate() {
            if v.is_array() || v.is_object() {
                return Err("projection_unrenderable");
            }
            let label = v
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| v.to_string());
            options.push(json!({"key":format!("option-{n}"),"label":text(&label)?}));
        }
        node["options"] = json!(options);
    }
    match typ {
        "object" => {
            let props = s["properties"]
                .as_object()
                .ok_or("projection_unrenderable")?;
            if props.len() > COLLECTION {
                return Err("projection_limit");
            }
            let mut fields = Vec::new();
            for (n, (name, rule)) in props.iter().enumerate() {
                let required = s["required"]
                    .as_array()
                    .is_some_and(|a| a.contains(&json!(name)));
                fields.push(form_node(
                    rule,
                    &format!("field-{n}"),
                    name,
                    required,
                    depth + 1,
                    nodes,
                )?);
            }
            node["fields"] = json!(fields);
        }
        "array" => node["items"] = form_node(&s["items"], "item", "Item", true, depth + 1, nodes)?,
        "string" | "integer" | "number" | "boolean" | "null" => {}
        _ => return Err("projection_unrenderable"),
    }
    Ok(node)
}
fn form_schema(request: &NativeRequest) -> &Value {
    let p = params(request);
    if claude(request) {
        &p["requested_schema"]
    } else {
        &p["requestedSchema"]
    }
}
fn tool_policy(v: &Value) -> ProjectionResult<Value> {
    let updates = v.as_array().ok_or("projection_unrenderable")?;
    if updates.len() > COLLECTION {
        return Err("projection_limit");
    }
    let mut projected = Vec::new();
    for update in updates {
        let o = update.as_object().ok_or("projection_unrenderable")?;
        if o.keys().any(|k| {
            ![
                "type",
                "rules",
                "behavior",
                "destination",
                "directories",
                "mode",
            ]
            .contains(&k.as_str())
        }) {
            return Err("projection_unrenderable");
        }
        let mut scope = json!({"operation":authority(update["type"].as_str().ok_or("projection_unrenderable")?)?});
        for name in ["behavior", "destination", "mode"] {
            if let Some(v) = o.get(name) {
                scope[name] = json!(authority(v.as_str().ok_or("projection_unrenderable")?)?);
            }
        }
        if let Some(rules) = update["rules"].as_array() {
            if rules.len() > COLLECTION {
                return Err("projection_limit");
            }
            let mut summary = Vec::new();
            for rule in rules {
                let r = rule.as_object().ok_or("projection_unrenderable")?;
                if r.keys()
                    .any(|k| !["toolName", "ruleContent"].contains(&k.as_str()))
                {
                    return Err("projection_unrenderable");
                }
                let mut shown = json!({"capability":authority(rule["toolName"].as_str().ok_or("projection_unrenderable")?)?});
                if let Some(v) = r.get("ruleContent") {
                    shown["pattern"] =
                        json!(authority(v.as_str().ok_or("projection_unrenderable")?)?);
                }
                summary.push(shown);
            }
            scope["rules"] = json!(summary);
        } else if o.contains_key("rules") {
            return Err("projection_unrenderable");
        }
        if let Some(v) = o.get("directories") {
            scope["directories"] = strings(v)?;
        }
        projected.push(scope);
    }
    Ok(json!({"kind":"native_tool_policy","updates":projected}))
}
/// The words of the choice that also applies the harness's offered settings, from their typed
/// operations (the "Scope of this choice" under it lists them exactly): Claude Code's own "don't ask
/// again" rules, by where they are kept, or its switch to accepting edits. Anything else keeps the
/// general words.
fn policy_label(scope: &Value) -> String {
    const GENERAL: &str = "Apply the offered native tool policy";
    let updates = scope["updates"].as_array().map(Vec::as_slice).unwrap_or_default();
    let all = |op: &str, field: &str, value: &str| !updates.is_empty() && updates.iter().all(|u| u["operation"] == op && u[field] == value);
    if all("addRules", "behavior", "allow") {
        let first = &updates[0]["destination"];
        if !updates.iter().all(|u| &u["destination"] == first) {
            return GENERAL.into();
        }
        return match first.as_str() {
            Some("session") => "Allow for this session",
            Some("localSettings") => "Allow, and don't ask again in this project",
            Some("projectSettings") => "Allow, and don't ask again in this project (in its shared settings)",
            Some("userSettings") => "Allow, and don't ask again in any project",
            _ => GENERAL,
        }
        .into();
    }
    if all("setMode", "mode", "acceptEdits") {
        return "Allow, and accept edits from now on".into();
    }
    GENERAL.into()
}
fn build(request: &NativeRequest) -> ProjectionResult<Model> {
    let mut m = Model::default();
    let p = params(request);
    target(request)?;
    capability(request)?;
    match request.family() {
        Family::LegacyCommand | Family::LegacyFile | Family::Command | Family::File => {
            decisions(request, &mut m)?
        }
        Family::Permissions => {
            let summary = permissions(&p["permissions"])?;
            m.scope = Some(summary.clone());
            add(
                &mut m,
                request,
                "allow_once",
                "Allow offered permissions for this turn",
                json!({"lifetime":"turn","permissions":summary}),
                json!({"kind":"permissions","permissions":p["permissions"],"scope":"turn"}),
            );
            // Native Scope::Session is explicitly installed/codec-qualified and
            // frozen in permissions_session. This is an explicit owner choice,
            // never the default or an inferred extension of the turn scope.
            add(
                &mut m,
                request,
                "allow_session",
                "Allow offered permissions for this native session",
                json!({"lifetime":"session","permissions":summary}),
                json!({"kind":"permissions","permissions":p["permissions"],"scope":"session"}),
            );
            m.offers.extend(negative(request).offers);
        }
        Family::Questions => {
            m.input = Some(questions(request)?);
            unchecked_add(
                &mut m,
                "submit",
                "Submit answers",
                Value::Null,
                json!({"kind":"questions"}),
            );
        }
        Family::Tool => {
            add(
                &mut m,
                request,
                "allow_once",
                if plan_request(request) { "Approve the plan" } else { "Allow once" },
                json!({"lifetime":"once"}),
                json!({"kind":"tool","allow":true}),
            );
            if !request.suppress_always()
                && p["permission_suggestions"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty())
            {
                let scope = tool_policy(&p["permission_suggestions"])?;
                let label = policy_label(&scope);
                add(
                    &mut m,
                    request,
                    "policy_amendment",
                    &label,
                    scope,
                    json!({"kind":"tool","allow":true,"updatedPermissions":p["permission_suggestions"]}),
                );
            }
            m.offers.extend(negative(request).offers);
        }
        Family::Form => {
            let schema = form_schema(request);
            native_requests::supported_form(schema).map_err(|_| "projection_unrenderable")?;
            let mut nodes = 0;
            let node = form_node(schema, "root", "Form", true, 0, &mut nodes)?;
            m.input = Some(json!({"kind":"form","fields":node["fields"]}));
            unchecked_add(
                &mut m,
                "submit",
                "Submit form",
                Value::Null,
                json!({"kind":"elicitation","action":"accept"}),
            );
            m.offers.extend(negative(request).offers);
        }
        Family::Url => {
            m = negative(request);
            let raw = request.external_url().ok_or("external_authority_unqualified")?;
            m.external_step = Some(json!({"kind":"url","label":"Open required step","site":external_site(raw)?}));
        }
        Family::ExternalForm | Family::Verification => m = negative(request),
    }
    // Appended negatives are re-keyed with this complete immutable offer order.
    for (n, offer) in m.offers.iter_mut().enumerate() {
        offer.public["key"] = json!(format!("choice-{n}"));
    }
    Ok(m)
}
fn target(request: &NativeRequest) -> ProjectionResult<Option<String>> {
    let p = params(request);
    let value = match request.family() {
        Family::LegacyCommand | Family::Command => p["command"].as_str(),
        Family::File | Family::LegacyFile => p["grantRoot"].as_str().or_else(|| p["cwd"].as_str()),
        Family::Tool => p["input"]["file_path"]
            .as_str()
            .or_else(|| p["input"]["path"].as_str()),
        _ => None,
    };
    value.map(authority).transpose()
}
/// Claude Code asking to leave plan mode with its plan (its ExitPlanMode tool, by its typed name):
/// its answers read as Claude Code's own, approve the plan or keep planning.
fn plan_request(request: &NativeRequest) -> bool {
    request.family() == Family::Tool && params(request)["tool_name"] == "ExitPlanMode"
}
/// The words an owner reads before answering a tool request, from its own typed input: the command
/// it runs (`command`, as Claude Code's Bash asks) or the plan it asks to start (`plan`, as its
/// ExitPlanMode asks), with the command's own description. Display only: it decides no offer and
/// is never an answer's authority. Line breaks and tabs stay; other control and direction
/// characters are left out and credentials redacted; `exact` is false when anything was left out,
/// redacted or shortened.
fn preview(request: &NativeRequest) -> Option<Value> {
    if request.family() != Family::Tool {
        return None;
    }
    let input = &params(request)["input"];
    let (kind, raw) = match (input["command"].as_str(), input["plan"].as_str()) {
        (Some(command), _) => ("command", command),
        (None, Some(plan)) => ("plan", plan),
        _ => return None,
    };
    let kept: String = raw
        .chars()
        .filter(|c| matches!(*c, '\n' | '\t') || !(c.is_control() || matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')))
        .collect();
    let shown: String = crate::redact::redact(&kept).chars().take(PREVIEW).collect();
    let mut out = json!({"kind": kind, "exact": shown == raw, "text": shown});
    if kind == "command" {
        if let Some(description) = input["description"].as_str().and_then(|d| text(d).ok()).filter(|d| !d.trim().is_empty()) {
            out["description"] = json!(description);
        }
    }
    Some(out)
}
pub(super) fn project(request: &NativeRequest, mut public: Value) -> Value {
    let model = build(request);
    let mut reason = if request.family() == Family::Url {
        "external_authority_required"
    } else if matches!(
        request.family(),
        Family::ExternalForm | Family::Verification
    ) {
        "external_authority_unqualified"
    } else {
        "ready"
    };
    let mut model = match model {
        Ok(m) => m,
        Err(code) => {
            reason = code;
            negative(request)
        }
    };
    public["reason_code"] = json!(reason);
    public["choices"] = json!(model
        .offers
        .iter()
        .map(|o| o.public.clone())
        .collect::<Vec<_>>());
    if let Some(input) = model.input.take() {
        if request.family() == Family::Questions {
            let mut legacy = input["fields"].clone();
            for f in legacy.as_array_mut().into_iter().flatten() {
                f["question"] = f["label"].clone();
            }
            public["questions"] = legacy;
        }
        public["input"] = input;
    }
    if let Some(scope) = model.scope.take() {
        public["requested_scope"] = scope;
    }
    if let Some(step) = model.external_step.take() {
        public["external_step"] = step;
    }
    if let Ok(value) = capability(request) {
        public["capability"] = value;
    }
    if let Ok(Some(value)) = target(request) {
        public["target"] = json!(value);
    }
    if serde_json::to_vec(&public).map_or(true, |v| v.len() > BYTES) {
        for field in [
            "input",
            "questions",
            "requested_scope",
            "target",
            "capability",
        ] {
            public.as_object_mut().unwrap().remove(field);
        }
        public["reason_code"] = json!("projection_limit");
        public["bool_compatible"] = json!(false);
        public["choices"] = json!(negative(request)
            .offers
            .into_iter()
            .map(|o| o.public)
            .collect::<Vec<_>>());
    }
    // What the request asks to run, or the plan it asks to start, read before answering. Only when
    // it fits: a long preview never turns a request into one that cannot be answered.
    if let Some(preview) = preview(request) {
        let mut with = public.clone();
        with["preview"] = preview;
        if serde_json::to_vec(&with).is_ok_and(|v| v.len() <= BYTES) {
            public = with;
        }
    }
    // An unrenderable/limited authority never enables an old generic Allow shortcut.
    if public["reason_code"] != "ready" {
        public["bool_compatible"] = json!(false);
    }
    // Questions remain a valid pending descriptor when limits refuse their input.
    // An empty required list carries no invented or truncated actionable fields.
    if request.family() == Family::Questions && public.get("questions").is_none() {
        public["questions"] = json!([]);
    }
    crate::daemon::redact_value(public)
}
fn form_value(schema: &Value, value: &Value, depth: usize) -> ProjectionResult<Value> {
    if depth > DEPTH {
        return Err("invalid_answer");
    }
    if let Some(options) = schema["enum"].as_array() {
        let key = value.as_str().ok_or("invalid_answer")?;
        return options
            .iter()
            .enumerate()
            .find(|(n, _)| key == format!("option-{n}"))
            .map(|(_, v)| v.clone())
            .ok_or("invalid_answer");
    }
    match schema["type"].as_str() {
        Some("object") => {
            let fields = value.as_object().ok_or("invalid_answer")?;
            let props = schema["properties"].as_object().ok_or("invalid_answer")?;
            let mut content = serde_json::Map::new();
            for (key, v) in fields {
                let (name, rule) = props
                    .iter()
                    .enumerate()
                    .find(|(n, _)| *key == format!("field-{n}"))
                    .map(|(_, p)| p)
                    .ok_or("invalid_answer")?;
                content.insert(name.clone(), form_value(rule, v, depth + 1)?);
            }
            Ok(Value::Object(content))
        }
        Some("array") => {
            let items = value.as_array().ok_or("invalid_answer")?;
            if items.len() > COLLECTION {
                return Err("invalid_answer");
            }
            items
                .iter()
                .map(|v| form_value(&schema["items"], v, depth + 1))
                .collect::<ProjectionResult<Vec<_>>>()
                .map(Value::Array)
        }
        _ => Ok(value.clone()), // The original codec enforces primitive types and exact bounds.
    }
}
/// What an answer decided, in the offer's own public words, so every surface can say it afterwards.
pub(super) fn decided(public: &Value, answer: &Value) -> Option<Value> {
    if answer["kind"] == "choice" {
        let key = answer["choice_key"].as_str()?;
        let choices = public["choices"].as_array()?;
        let choice = choices.iter().find(|c| c["key"] == key)?;
        return Some(json!({"effect":choice["effect"],"label":choice["label"]}));
    }
    let effect = match answer["kind"].as_str()? {
        "tool" if answer["allow"] != true => "deny",
        "tool" if answer.get("updatedPermissions").is_some() => "policy_amendment",
        "tool" => "allow_once",
        "decision" => match answer["decision"].as_str()? {
            "approved" | "accept" => "allow_once",
            "approved_for_session" | "acceptForSession" => "allow_session",
            "decline" => "deny",
            "abort" | "cancel" => "cancel",
            _ => return None,
        },
        _ => return None,
    };
    Some(json!({"effect":effect}))
}
pub(super) fn translate(
    request: &NativeRequest,
    public: &Value,
    answer: &Value,
) -> ProjectionResult<Value> {
    let obj = answer.as_object().ok_or("invalid_answer")?;
    if obj
        .keys()
        .any(|k| !["kind", "choice_key", "fields"].contains(&k.as_str()))
        || answer["kind"] != "choice"
    {
        return Err("invalid_answer");
    }
    let key = answer["choice_key"].as_str().ok_or("invalid_answer")?;
    // Only the persisted, revision-bound projection was actually offered. A
    // shorter synthetic identity must not change the total-size eligibility or
    // reinterpret the first negative key as a private positive choice.
    let effect = public["choices"]
        .as_array()
        .and_then(|a| a.iter().find(|o| o["key"] == key))
        .and_then(|o| o["effect"].as_str())
        .ok_or("invalid_answer")?;
    let model = if public["reason_code"] == "ready" {
        build(request).map_err(|_| "invalid_answer")?
    } else {
        negative(request)
    };
    let offer = model
        .offers
        .iter()
        .find(|o| o.public["key"] == key && o.public["effect"] == effect)
        .ok_or("invalid_answer")?;
    let mut native = offer.answer.clone();
    if effect != "submit" {
        if obj.contains_key("fields") {
            return Err("invalid_answer");
        }
        return Ok(native);
    }
    let fields = answer.get("fields").ok_or("invalid_answer")?;
    match request.family() {
        Family::Questions => {
            let p = params(request);
            let questions = if claude(request) {
                &p["input"]["questions"]
            } else {
                &p["questions"]
            };
            let questions = questions.as_array().ok_or("invalid_answer")?;
            let fields = fields.as_object().ok_or("invalid_answer")?;
            if fields.len() != questions.len() {
                return Err("invalid_answer");
            }
            let mut answers = BTreeMap::new();
            for (n, q) in questions.iter().enumerate() {
                let field = fields
                    .get(&format!("field-{n}"))
                    .and_then(Value::as_object)
                    .ok_or("invalid_answer")?;
                if field.len() != 1 {
                    return Err("invalid_answer");
                }
                let values = if let Some(keys) = field.get("options") {
                    let keys = keys.as_array().ok_or("invalid_answer")?;
                    if keys.len() > COLLECTION {
                        return Err("invalid_answer");
                    }
                    let options = q["options"].as_array().ok_or("invalid_answer")?;
                    keys.iter()
                        .map(|key| {
                            let key = key.as_str().ok_or("invalid_answer")?;
                            options
                                .iter()
                                .enumerate()
                                .find(|(n, _)| key == format!("option-{n}"))
                                .and_then(|(_, o)| o["label"].as_str())
                                .map(str::to_owned)
                                .ok_or("invalid_answer")
                        })
                        .collect::<ProjectionResult<Vec<_>>>()?
                } else if let Some(other) = field.get("other") {
                    if !claude(request) && q["isOther"] != true && !q["options"].is_null() {
                        return Err("invalid_answer");
                    }
                    vec![other
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("invalid_answer")?
                        .to_string()]
                } else {
                    return Err("invalid_answer");
                };
                answers.insert(format!("field-{n}"), values);
            }
            native["answers"] = json!(answers);
        }
        Family::Form => native["content"] = form_value(form_schema(request), fields, 0)?,
        _ => return Err("invalid_answer"),
    }
    Ok(native)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(name: &str) -> NativeRequest {
        let vectors: Vec<Value> = serde_json::from_str(include_str!(
            "../../../fixtures/transcripts/ac274/native-vectors.json"
        ))
        .unwrap();
        let v = vectors.into_iter().find(|v| v["name"] == name).unwrap();
        let protocol = if v["harness"] == "claude" {
            Protocol::Claude21288
        } else {
            Protocol::Codex0158
        };
        let NativeMessage::Owner(r) = native_requests::decode(protocol, &v["request"]).unwrap()
        else {
            panic!("owner fixture")
        };
        r
    }
    fn public(r: &NativeRequest) -> Value {
        project(
            r,
            json!({"key":"fixture","revision":1,"run_id":"fixture","process_run_id":"fixture","family":super::super::family(r.family()),"lifecycle":"pending","default_to_no":r.default_to_no(),"suppress_always":r.suppress_always(),"bool_compatible":false}),
        )
    }
    #[test]
    fn an_answer_says_what_it_decided_in_the_offer_s_public_words() {
        let p = public(&request("command_command_accept"));
        let offered = p["choices"].as_array().unwrap();
        let allow = offered.iter().find(|c| c["effect"] == "allow_once").unwrap();
        let chosen = json!({"kind":"choice","choice_key":allow["key"]});
        assert_eq!(decided(&p, &chosen), Some(json!({"effect":"allow_once","label":"Allow once"})));
        assert_eq!(decided(&p, &json!({"kind":"choice","choice_key":"choice-99"})), None);
        // The yes-or-no route answers in the tool's own typed words.
        assert_eq!(decided(&p, &json!({"kind":"decision","decision":"accept"})), Some(json!({"effect":"allow_once"})));
        assert_eq!(decided(&p, &json!({"kind":"decision","decision":"decline"})), Some(json!({"effect":"deny"})));
        assert_eq!(decided(&p, &json!({"kind":"decision","decision":"abort"})), Some(json!({"effect":"cancel"})));
        assert_eq!(decided(&p, &json!({"kind":"tool","allow":true})), Some(json!({"effect":"allow_once"})));
        assert_eq!(decided(&p, &json!({"kind":"tool","allow":false,"message":"no"})), Some(json!({"effect":"deny"})));
        assert_eq!(decided(&p, &json!({"kind":"decision","decision":{"denied":{"rejection":"no"}}})), None);
    }
    #[test]
    fn a_stored_negative_projection_cannot_reinterpret_a_positive_private_key() {
        let r = request("command_command_accept");
        // A total-size fallback issued only negatives even though the private
        // offer also has Allow. Eligibility is the actually persisted projection.
        let mut p = public(&r);
        p["reason_code"] = json!("projection_limit");
        p["choices"] = json!(negative(&r)
            .offers
            .into_iter()
            .map(|o| o.public)
            .collect::<Vec<_>>());
        let typed = translate(&r, &p, &json!({"kind":"choice","choice_key":"choice-0"})).unwrap();
        assert_eq!(typed, json!({"kind":"decision","decision":"decline"}));
        assert!(translate(
            &r,
            &p,
            &json!({"kind":"choice","choice_key":"choice-0","fields":{}})
        )
        .is_err());
    }
    #[test]
    fn nested_form_translation_restores_private_names_and_enum_values() {
        let schema = json!({"type":"object","properties":{"privateNativeName":{"type":"object","properties":{"nativeColor":{"type":"string","enum":["red","blue"]}},"required":["nativeColor"]},"arrayNative":{"type":"array","items":{"type":"integer","minimum":1}}},"required":["privateNativeName"]});
        let mut count = 0;
        let shown = form_node(&schema, "root", "Form", true, 0, &mut count).unwrap();
        assert!(shown["fields"][0].get("default").is_none());
        // serde_json's map order: arrayNative precedes privateNativeName.
        let selected = json!({"field-0":[1,2],"field-1":{"field-0":"option-1"}});
        assert_eq!(
            form_value(&schema, &selected, 0).unwrap(),
            json!({"arrayNative":[1,2],"privateNativeName":{"nativeColor":"blue"}})
        );
        assert!(form_value(&schema, &json!({"field-1":{"nativeColor":"blue"}}), 0).is_err());
        assert!(form_value(&schema, &json!({"field-1":{"field-0":"blue"}}), 0).is_err());
    }
    #[test]
    fn authority_display_changes_and_nested_size_limits_never_offer_allow() {
        assert!(authority("/fixture/\u{202e}private").is_err());
        assert!(authority(&"x".repeat(DISPLAY + 1)).is_err());
        let mut node = json!({"type":"string"});
        for _ in 0..DEPTH + 2 {
            node = json!({"type":"array","items":node});
        }
        assert_eq!(
            form_node(&node, "field-0", "Nested", true, 0, &mut 0).unwrap_err(),
            "projection_limit"
        );
    }
    #[test]
    fn capability_identity_changes_refuse_positive_opaque_choices() {
        for field in ["tool_name", "tool_kind", "mcp_server"] {
            for value in [
                "Write\u{202e}".to_string(),
                "sk-proj-syntheticSYNTHETICabcdefghijkl012345".to_string(),
                "x".repeat(DISPLAY + 1),
            ] {
                let original = request("claude_native_veto");
                let mut envelope = original.envelope().clone();
                envelope["request"][field] = json!(value);
                let NativeMessage::Owner(r) =
                    native_requests::decode(Protocol::Claude21288, &envelope).unwrap()
                else {
                    panic!("valid installed-shape metadata fixture")
                };
                let shown = public(&r);
                assert!(shown["choices"].as_array().unwrap().iter().all(|c|matches!(c["effect"].as_str(),Some("deny"|"cancel"))),"identity cannot be silently redacted/stripped/dropped while retaining Allow: {field}");
                assert_ne!(shown["reason_code"], "ready");
                assert_eq!(
                    translate(
                        &r,
                        &shown,
                        &json!({"kind":"choice","choice_key":shown["choices"][0]["key"]})
                    )
                    .unwrap(),
                    json!({"kind":"tool","allow":false})
                );
            }
        }
    }
    #[test]
    fn unrepresented_native_form_constructs_are_visible_negative_only() {
        for schema in [
            json!({"type":"object","properties":{"label":{"type":"string"}},"additionalProperties":true}),
            json!({"type":"object","properties":{"label":{"type":"string"}},"additionalProperties":{"type":"string"}}),
            json!({"type":"object","properties":{"label":true}}),
            json!({"type":"object","properties":{"label":{"enum":["A","B"]}}}),
        ] {
            // Codex0.158's native form is a closed primitive-field schema;
            // these JSON Schema constructs must not be admitted by its codec.
            let codex = request("codex_form_accept");
            let mut envelope = codex.envelope().clone();
            envelope["params"]["requestedSchema"] = schema.clone();
            assert!(matches!(
                native_requests::decode(Protocol::Codex0158, &envelope),
                Err(native_requests::CodecError::Malformed)
            ), "invalid Codex form: {schema}");

            // Claude's installed-shape elicitation admits these schema objects.
            // Only that genuine codec path can reach renderer unsupported handling.
            let claude = request("claude_form_accept");
            let mut envelope = claude.envelope().clone();
            envelope["request"]["requested_schema"] = schema;
            let NativeMessage::Owner(r) =
                native_requests::decode(Protocol::Claude21288, &envelope).unwrap()
            else {
                panic!("Claude codec form fixture")
            };
            let shown = public(&r);
            assert_eq!(shown["reason_code"], "projection_unrenderable");
            assert!(shown.get("input").is_none());
            let choices = shown["choices"].as_array().unwrap();
            assert!(!choices.is_empty(), "qualified negatives remain available");
            for choice in choices {
                let action = match choice["effect"].as_str() {
                    Some("deny") => "decline",
                    Some("cancel") => "cancel",
                    _ => panic!("unrepresented form offered a positive answer"),
                };
                let typed = translate(&r, &shown, &json!({"kind":"choice","choice_key":choice["key"]})).unwrap();
                let typed: native_requests::Answer = serde_json::from_value(typed).unwrap();
                assert_eq!(native_requests::encode(&r, r.context(), &typed).unwrap(), json!({
                    "type":"control_response", "response":{
                        "subtype":"success", "request_id":"request-7", "response":{"action":action}
                    }
                }));
            }
        }
    }
}
