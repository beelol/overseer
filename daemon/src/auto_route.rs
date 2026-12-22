//! Allowlisted harness model discovery. A catalog reports availability and
//! supported efforts; it does not establish capability tier or allowance cost.

use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

use crate::auto_quota::QuotaSnapshot;
use crate::auto_select::{self, Allowance, CapabilityTier, Fit, Health, Route, Sandbox};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DiscoveredModel {
    pub model: String,
    #[serde(default, rename = "displayName", skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
    pub is_default: bool,
    pub modalities: Vec<String>,
    /// The catalog's typed successor (`upgrade`): the model Codex offers in its place.
    /// Catalogs recorded before it was read leave it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upgrade: Option<String>,
    /// The catalog's `modelSpecialty` (for example `cyber`): not for ordinary work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specialty: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ModelCatalog {
    pub observed_ms: i64,
    pub expires_ms: i64,
    pub models: Vec<DiscoveredModel>,
}

/// Exact MCP tool names observed in a connected Codex runtime for one cwd.
/// This is discovery evidence, not proof that a future child has permission
/// to call a tool; dispatch must recheck effective policy at launch.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ToolCatalog {
    pub observed_ms: i64,
    pub expires_ms: i64,
    pub tools: BTreeSet<String>,
}

/// Codex routes from the account's own `model/list`. A listed model joins with the tier,
/// effort and published rate `daemon/route-models.json` gives it. One the table does not
/// name joins only through the catalog's typed fields: as the `upgrade` of a listed model
/// the table names (that model's tier and effort, no published rate yet), or as the
/// catalog's own default (general work at its default effort). A model whose `upgrade` is
/// listed, one with a `modelSpecialty`, and any GPT generation below 6 (the owner's rule)
/// are never offered. The effort must be one the catalog reports for the model.
pub fn codex_auto_routes(
    catalog: &ModelCatalog,
    tools: &ToolCatalog,
    quota: Option<&QuotaSnapshot>,
    profile_id: &str,
    now_ms: i64,
) -> Vec<Route> {
    if now_ms < catalog.observed_ms || now_ms >= catalog.expires_ms
        || now_ms < tools.observed_ms || now_ms >= tools.expires_ms {
        return Vec::new();
    }
    let mut routes = Vec::new();
    for model in &catalog.models {
        let Some((tier, effort, expected_cost)) = codex_prior(catalog, model) else { continue };
        if !model.efforts.iter().any(|available| *available == effort) { continue; }
        routes.push(Route {
            id: format!("{profile_id}/{}/{}", model.model, effort),
            harness: "codex-app".into(), provider: "openai".into(), endpoint: "codex".into(),
            profile_id: profile_id.into(), pool_id: profile_id.into(),
            model: model.model.clone(), resolved_model_version: None,
            effort, tier,
            tools: tools.tools.clone(), context_limit: None, supports_approvals: true,
            sandbox: Sandbox::WorkspaceWrite,
            supported_sandboxes:Some(BTreeSet::from([Sandbox::ReadOnly, Sandbox::WorkspaceWrite])),
            recommended_default: model.is_default, expected_cost,
            quota: auto_select::observed_allowance(quota, &model.model, now_ms),
            quota_blocks: quota.map(|value| value.blocking_scopes(&model.model, now_ms)).unwrap_or_default(),
            fit: Fit::Unknown, health: Health::Unknown,
            unresolved_quota_pool_identity:false, in_flight_pool_claim:false, endpoint_recovery_in_flight:false,
        });
    }
    routes
}

/// The tier, effort and published rate route picking gives one listed Codex model, or
/// none when route picking does not offer it.
fn codex_prior(catalog: &ModelCatalog, model: &DiscoveredModel)
    -> Option<(CapabilityTier, String, Option<crate::auto_select::ExpectedCost>)> {
    let table = &crate::route_models::get().codex;
    if table.below_minimum(&model.model) || model.specialty.is_some() {
        return None;
    }
    let listed = |name: &str| catalog.models.iter().any(|other| other.model == name);
    if model.upgrade.as_deref().is_some_and(|next| next != model.model && listed(next)) {
        return None;
    }
    if let Some(prior) = table.models.get(&model.model) {
        return Some((prior.tier, prior.effort.clone(), table.expected_cost(&model.model)));
    }
    if let Some(prior) = catalog.models.iter()
        .filter(|older| older.upgrade.as_deref() == Some(model.model.as_str()))
        .find_map(|older| table.models.get(&older.model)) {
        return Some((prior.tier, prior.effort.clone(), None));
    }
    if model.is_default {
        return model.default_effort.clone().map(|effort| (CapabilityTier::General, effort, None));
    }
    None
}

/// An explicit read-only reviewer needs native availability, not an inferred
/// work tier. Ordinary Auto keeps its capability priors; this catalog never
/// claims that an unknown model is suitable for automatic coding work.
pub fn codex_review_routes(catalog: &ModelCatalog, tools: &ToolCatalog,
    quota: Option<&QuotaSnapshot>, profile_id: &str, now_ms: i64) -> Vec<Route> {
    if now_ms < catalog.observed_ms || now_ms >= catalog.expires_ms
        || now_ms < tools.observed_ms || now_ms >= tools.expires_ms { return Vec::new(); }
    let table = &crate::route_models::get().codex;
    catalog.models.iter().filter_map(|model| {
        if !model.modalities.iter().any(|kind| kind == "text") || table.below_minimum(&model.model) { return None; }
        let effort = model.efforts.iter().find(|effort| effort.as_str() == "high")
            .or_else(|| model.default_effort.as_ref().filter(|effort| model.efforts.contains(effort)))
            .or_else(|| model.efforts.first())?;
        Some(Route { id:format!("{profile_id}/{}/{effort}",model.model),
            harness:"codex-app".into(),provider:"openai".into(),endpoint:"codex".into(),
            profile_id:profile_id.into(),pool_id:profile_id.into(),model:model.model.clone(),
            resolved_model_version:None,effort:effort.clone(),tier:CapabilityTier::General,
            tools:tools.tools.clone(),context_limit:None,supports_approvals:true,
            sandbox:Sandbox::ReadOnly,supported_sandboxes:Some(BTreeSet::from([Sandbox::ReadOnly])),
            recommended_default:false,expected_cost:table.expected_cost(&model.model),
            quota:auto_select::observed_allowance(quota,&model.model,now_ms),
            quota_blocks:quota.map(|value|value.blocking_scopes(&model.model,now_ms)).unwrap_or_default(),
            fit:Fit::Unknown,health:Health::Unknown,unresolved_quota_pool_identity:false,
            in_flight_pool_claim:false,endpoint_recovery_in_flight:false })
    }).collect()
}

/// Claude Code's documented aliases (`daemon/route-models.json`, from the pinned version's
/// model docs). An alias moves with Claude Code's releases, so it is not a model-version
/// identity or a consumption estimate; learning pools observations only after later
/// actual-model attribution.
pub fn claude_auto_routes(
    auth: &crate::auto_collect::ClaudeAuth,
    quota: Option<&QuotaSnapshot>,
    profile_id: &str,
    now_ms: i64,
) -> Vec<Route> {
    if now_ms < auth.observed_ms || now_ms >= auth.observed_ms.saturating_add(60_000) {
        return Vec::new();
    }
    claude_prior_routes(quota, profile_id, now_ms)
}

/// Claude's documented aliases on one profile, cheapest tier first, with the allowance its
/// latest reading shows. The caller establishes the account identity (a fresh auth read
/// for an Auto root; the recorded identity, which the booking rechecks, for a Swarm worker).
pub fn claude_prior_routes(quota: Option<&QuotaSnapshot>, profile_id: &str, now_ms: i64) -> Vec<Route> {
    let table = &crate::route_models::get().claude;
    let mut aliases: Vec<_> = table.aliases.iter().collect();
    aliases.sort_by(|(a, left), (b, right)| (left.tier, a).cmp(&(right.tier, b)));
    aliases.into_iter()
        .map(|(model, prior)| Route {
            id:format!("{profile_id}/{model}/{}", prior.effort), harness:"claude".into(),
            provider:"anthropic".into(), endpoint:"claude-code".into(),
            profile_id:profile_id.into(), pool_id:profile_id.into(),
            model:model.clone(), resolved_model_version:None, effort:prior.effort.clone(), tier:prior.tier,
            tools:BTreeSet::new(), context_limit:None, supports_approvals:true,
            sandbox:Sandbox::WorkspaceWrite,
            supported_sandboxes:Some(BTreeSet::from([Sandbox::ReadOnly, Sandbox::WorkspaceWrite])),
            recommended_default:prior.recommended, expected_cost:table.expected_cost(model),
            quota:auto_select::observed_allowance(quota, model, now_ms),
            quota_blocks:quota.map(|value| value.blocking_scopes(model, now_ms)).unwrap_or_default(),
            fit:Fit::Unknown, health:Health::Unknown,
            unresolved_quota_pool_identity:false, in_flight_pool_claim:false, endpoint_recovery_in_flight:false,
        }).collect()
}

/// Claude Code's documented aliases as a model list, cheapest tier first, each with the effort
/// levels the pinned Claude Code documents. Claude Code reports no list of its own to the
/// daemon, so none is a default: with no model named the account's own default runs.
pub fn claude_alias_catalog(observed_ms: i64) -> ModelCatalog {
    let table = &crate::route_models::get().claude;
    let mut aliases: Vec<_> = table.aliases.iter().collect();
    aliases.sort_by(|(a, left), (b, right)| (left.tier, a).cmp(&(right.tier, b)));
    let efforts: Vec<String> = crate::adapters::CLAUDE_EFFORTS.iter().map(|effort| effort.to_string()).collect();
    ModelCatalog {
        observed_ms,
        expires_ms: observed_ms.saturating_add(300_000),
        models: aliases.into_iter().map(|(model, _)| DiscoveredModel {
            model: model.clone(), display_name: None, efforts: efforts.clone(), default_effort: None,
            is_default: false, modalities: Vec::new(), upgrade: None, specialty: None,
        }).collect(),
    }
}

/// What `auto.models.list` answers: an account's own model list, the one every surface offers
/// (the Mac's composer and the phone). Codex: the list its account last reported (`model/list`,
/// recorded by `auto.models.refresh`), each model with its own efforts; `null` until one is read.
/// Claude Code: its documented aliases. `efforts` are the levels the account's tool takes
/// whatever the model (Claude Code's); it is empty where each model has its own (Codex).
pub fn account_model_list(profile_id: &str, harness: &str, recorded: Option<ModelCatalog>, now_ms: i64) -> Value {
    let claude = harness == "claude";
    let catalog = if claude { Some(claude_alias_catalog(now_ms)) } else { recorded };
    let efforts: &[&str] = if claude { crate::adapters::CLAUDE_EFFORTS } else { &[] };
    let fresh = catalog.as_ref().is_some_and(|c| now_ms >= c.observed_ms && now_ms < c.expires_ms);
    serde_json::json!({"profile_id": profile_id, "catalog": catalog, "fresh": fresh, "efforts": efforts})
}

/// OpenCode's own local list. A model joins when it reports tool calling and is either
/// verified with OpenCode in the local catalogue or an open-weight model the route-models
/// table names (with its sources); that is a task-capability prior, not a claim that a
/// configured proxy serves those weights or has free allowance. Unknown local model
/// identities remain manual until supported by stronger evidence.
pub fn opencode_local_routes(catalog: &crate::auto_opencode::LocalCatalog,
    profile_id: &str, now_ms: i64) -> Vec<Route> {
    if now_ms < catalog.observed_ms || now_ms >= catalog.expires_ms { return Vec::new(); }
    let verified = crate::local::catalogue().into_iter()
        .filter(|entry| entry.verified_with("opencode"))
        .map(|entry| entry.tag).collect::<BTreeSet<_>>();
    catalog.models.iter().filter_map(|model| {
        let model_id = model.model.strip_prefix(&format!("{}/", model.provider_id))?;
        let open_weight = crate::route_models::get().opencode.open_weight.get(model_id)
            .filter(|prior| model.reasoning || !prior.needs_reasoning);
        if !model.toolcall || (open_weight.is_none() && !verified.contains(model_id)) { return None; }
        let tier = open_weight.map(|prior| prior.tier).unwrap_or(CapabilityTier::General);
        opencode_route(model, profile_id, tier)
    }).collect()
}

/// The common endpoint identity and transport of discovered and manually selected local models.
pub(crate) fn opencode_route(model: &crate::auto_opencode::LocalModel, profile_id: &str,
    tier: CapabilityTier) -> Option<Route> {
    let port = crate::auto_opencode::verified_loopback_port(&model.endpoint)?;
    let mut pool = Sha256::new();
    pool.update(b"overseer:auto:opencode-local-socket:v2\0");
    pool.update(port.to_be_bytes());
    Some(Route {
        id:format!("{profile_id}/{}/default", model.model), harness:"opencode".into(),
        provider:model.provider_id.clone(), endpoint:model.endpoint.clone(),
        profile_id:profile_id.into(), pool_id:format!("local-endpoint/{:x}", pool.finalize()),
        model:model.model.clone(), resolved_model_version:None,
        effort:"default".into(), tier,
        tools:BTreeSet::new(), context_limit:model.context_limit,
        // The guarded inline config can expose either read-only tools or
        // a non-interactive writer launched in the selected worktree.
        // It cannot stop to request an approval over the CLI transport.
        supports_approvals:false, sandbox:Sandbox::WorkspaceWrite,
        supported_sandboxes:Some(BTreeSet::from([Sandbox::ReadOnly, Sandbox::WorkspaceWrite])),
        recommended_default:model.is_default, expected_cost:None, quota:Allowance::Unknown,
        quota_blocks:Vec::new(),
        fit:Fit::Unknown, health:Health::Unknown,
        unresolved_quota_pool_identity:false, in_flight_pool_claim:false, endpoint_recovery_in_flight:false,
    })
}

fn identifier(value: &Value) -> Result<String> {
    let s = value
        .as_str()
        .ok_or_else(|| anyhow!("model catalog identifier is missing"))?;
    if s.is_empty()
        || s.len() > 120
        || !s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(anyhow!("unsupported model catalog identifier"));
    }
    Ok(s.to_string())
}

/// Parse a complete Codex `model/list` result. Only allowlisted, bounded
/// machine-readable fields survive; descriptions and price-like values do not.
/// Partial pagination and schema drift are unknown rather than partial routes.
pub fn parse_codex_catalog(value: &Value, observed_ms: i64) -> Result<ModelCatalog> {
    if !value.get("nextCursor").is_none_or(Value::is_null) {
        return Err(anyhow!("model catalog pagination is incomplete"));
    }
    let data = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("model catalog data is unavailable"))?;
    if data.len() > 128 {
        return Err(anyhow!("model catalog exceeded its bound"));
    }
    let mut seen = BTreeSet::new();
    let mut models = Vec::new();
    for item in data {
        let hidden = match item.get("hidden") {
            None => false,
            Some(Value::Bool(v)) => *v,
            _ => return Err(anyhow!("invalid hidden model flag")),
        };
        if hidden {
            continue;
        }
        let model = identifier(item.get("model").unwrap_or(&Value::Null))?;
        if !seen.insert(model.clone()) {
            return Err(anyhow!("duplicate model catalog entry"));
        }
        let values = item
            .get("supportedReasoningEfforts")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("supported efforts are unavailable"))?;
        if values.len() > 16 {
            return Err(anyhow!("too many model efforts"));
        }
        let mut efforts = Vec::new();
        let mut effort_set = BTreeSet::new();
        for effort in values {
            let name = identifier(effort.get("reasoningEffort").unwrap_or(&Value::Null))?;
            if !effort_set.insert(name.clone()) {
                return Err(anyhow!("duplicate model effort"));
            }
            efforts.push(name);
        }
        let default_effort = match item.get("defaultReasoningEffort") {
            None | Some(Value::Null) => None,
            Some(value) => Some(identifier(value)?),
        };
        if default_effort
            .as_ref()
            .is_some_and(|e| !effort_set.contains(e))
        {
            return Err(anyhow!("default effort is not supported"));
        }
        let is_default = match item.get("isDefault") {
            None => false,
            Some(Value::Bool(v)) => *v,
            _ => return Err(anyhow!("invalid default model flag")),
        };
        let mut modalities = Vec::new();
        if let Some(values) = item.get("inputModalities") {
            let values = values
                .as_array()
                .ok_or_else(|| anyhow!("invalid input modalities"))?;
            if values.len() > 16 {
                return Err(anyhow!("too many input modalities"));
            }
            for value in values {
                modalities.push(identifier(value)?);
            }
        }
        // Presentation metadata never changes the exact launch identifier. Old
        // cached catalogs and harnesses without a label fall back to the ID.
        let display_name = item
            .get("displayName")
            .and_then(Value::as_str)
            .filter(|s| {
                !s.trim().is_empty() && s.chars().count() <= 120 && !s.chars().any(char::is_control)
            })
            .map(str::to_owned);
        let optional_identifier = |field: &str| match item.get(field) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => identifier(value).map(Some),
        };
        let upgrade = optional_identifier("upgrade")?;
        let specialty = optional_identifier("modelSpecialty")?;
        models.push(DiscoveredModel {
            model,
            display_name,
            efforts,
            default_effort,
            is_default,
            modalities,
            upgrade,
            specialty,
        });
    }
    Ok(ModelCatalog {
        observed_ms,
        expires_ms: observed_ms.saturating_add(300_000),
        models,
    })
}

/// `mcpServerStatus/list` returns descriptions and arbitrary schemas. Retain
/// only bounded server/tool identities for connected, error-free servers.
pub fn parse_codex_tools(value: &Value, observed_ms: i64) -> Result<ToolCatalog> {
    if !value.get("nextCursor").is_none_or(Value::is_null) {
        return Err(anyhow!("tool inventory pagination is incomplete"));
    }
    let servers = value.get("data").and_then(Value::as_array)
        .ok_or_else(|| anyhow!("tool inventory data is unavailable"))?;
    if servers.len() > 64 {
        return Err(anyhow!("tool inventory exceeded its server bound"));
    }
    let mut names = BTreeSet::new();
    let mut tools = BTreeSet::new();
    for server in servers {
        let name = identifier(server.get("name").unwrap_or(&Value::Null))?;
        if !names.insert(name.clone()) {
            return Err(anyhow!("duplicate tool server"));
        }
        let status = server.get("runtimeStatus").and_then(Value::as_str);
        if !matches!(status, Some("connected" | "notStarted" | "starting" | "authenticationRequired" | "failed" | "cancelled" | "disabled") | None) {
            return Err(anyhow!("unsupported tool server status"));
        }
        let auth = server.get("authStatus").and_then(Value::as_str);
        if !matches!(auth, Some("unknown" | "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth")) {
            return Err(anyhow!("unsupported tool server auth status"));
        }
        if status != Some("connected")
            || !matches!(auth, Some("unsupported" | "bearerToken" | "oAuth"))
            || !server.get("toolsError").is_none_or(Value::is_null) {
            continue;
        }
        let entries = server.get("tools").and_then(Value::as_object)
            .ok_or_else(|| anyhow!("connected tool server has no catalog"))?;
        if entries.len() > 128 || tools.len() + entries.len() > 256 {
            return Err(anyhow!("tool inventory exceeded its tool bound"));
        }
        for (key, tool) in entries {
            let canonical = identifier(&Value::String(key.clone()))?;
            if tool.get("name").and_then(Value::as_str) != Some(key.as_str()) {
                return Err(anyhow!("tool name disagrees with its catalog key"));
            }
            tools.insert(format!("{name}/{canonical}"));
        }
    }
    Ok(ToolCatalog { observed_ms, expires_ms: observed_ms.saturating_add(60_000), tools })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_review_models_are_native_and_read_only_without_changing_auto_priors() {
        let native = |name: &str, is_default| DiscoveredModel {
            model:name.into(),display_name:Some("New native model".into()),
            efforts:vec!["low".into(),"high".into()],default_effort:Some("low".into()),
            is_default,modalities:vec!["text".into()],upgrade:None,specialty:None };
        let catalog = ModelCatalog { observed_ms:10, expires_ms:100, models:vec![native("native-new-review-model", false)] };
        let tools = ToolCatalog { observed_ms:10,expires_ms:100,tools:BTreeSet::new() };
        assert!(codex_auto_routes(&catalog,&tools,None,"profile",20).is_empty(),
            "a new native model must not gain ordinary Auto coding capability by being listed");
        let reviews = codex_review_routes(&catalog,&tools,None,"profile",20);
        assert_eq!(reviews.len(),1);
        assert_eq!(reviews[0].model,"native-new-review-model");
        assert_eq!(reviews[0].effort,"high");
        assert_eq!(reviews[0].sandbox,Sandbox::ReadOnly);
        assert_eq!(reviews[0].supported_sandboxes,Some(BTreeSet::from([Sandbox::ReadOnly])));
        assert!(codex_review_routes(&catalog,&tools,None,"profile",100).is_empty());
        let mut no_text = catalog; no_text.models[0].modalities=vec!["image".into()];
        assert!(codex_review_routes(&no_text,&tools,None,"profile",20).is_empty());
        let old = ModelCatalog { observed_ms:10, expires_ms:100, models:vec![native("gpt-5.6-luna", true)] };
        assert!(codex_review_routes(&old,&tools,None,"profile",20).is_empty(), "no GPT below 6 for a review either");
    }

    #[test]
    fn claude_alias_routes_keep_family_quota_and_do_not_claim_tools_or_model_charges() {
        let now = 1_800_000_000_000_i64;
        let auth = crate::auto_collect::ClaudeAuth { fingerprint:"f".repeat(64), observed_ms:now, plan:None };
        let quota = crate::auto_quota::parse_claude_rate_limit_event(&json!({"type":"rate_limit_event",
            "rate_limit_info":{"status":"rejected","rateLimitType":"seven_day_opus",
                "resetsAt":1800003600,"unifiedWindows":{"five_hour":{"utilization":0.3,"resetsAt":1800003600}}}}),
            "system-claude", now).unwrap();
        let routes = claude_auto_routes(&auth, Some(&quota), "system-claude", now);
        assert_eq!(routes.iter().map(|r| (r.model.as_str(), r.effort.as_str(), r.tier)).collect::<Vec<_>>(),
            vec![("haiku", "low", CapabilityTier::Light), ("sonnet", "medium", CapabilityTier::General),
                 ("opus", "high", CapabilityTier::Frontier)], "Claude Code's documented aliases, cheapest tier first");
        assert_eq!(routes.iter().filter(|r| r.recommended_default).map(|r| r.model.as_str()).collect::<Vec<_>>(), vec!["sonnet"]);
        assert_eq!(routes[1].quota, crate::auto_select::Allowance::ObservedNonExhausted);
        assert!(routes.iter().all(|r| r.tools.is_empty()));
        assert!(routes.iter().all(|r| r.expected_cost.as_ref().is_some_and(|c| c.unit == "anthropic-api-usd-per-1m-tokens")));
        assert_eq!(routes[2].quota, crate::auto_select::Allowance::Exhausted);
        assert!(claude_auto_routes(&auth, Some(&quota), "system-claude", now + 60_000).is_empty());
    }

    #[test]
    fn local_opencode_prior_preserves_unknown_allowance_and_excludes_unknown_models() {
        let now = 1_800_000_000_000_i64;
        let local = |provider: &str, model: &str, toolcall, reasoning| crate::auto_opencode::LocalModel {
            provider_id:provider.into(), model:format!("{provider}/{model}"),
            endpoint:format!("http://127.0.0.1:{}/v1", if provider == "a" { 47811 } else { 47812 }),
            context_limit:Some(32_000), toolcall, reasoning,
            variants:vec![], is_default:provider == "a",
        };
        let catalog = crate::auto_opencode::LocalCatalog { observed_ms:now,
            expires_ms:now + 60_000, models:vec![
                local("a", "gpt-oss-120b", true, true),
                local("b", "gpt-oss-120b", true, true),
                local("b", "unknown-model", true, true),
                local("b", "gpt-oss-20b", true, true),
                local("b", "qwen3-coder:30b", true, false),
                local("b", "gpt-oss-120b", false, true),
            ] };
        let routes = opencode_local_routes(&catalog, "p-local", now);
        assert_eq!(routes.len(), 3);
        assert!(routes.iter().any(|route| route.model == "b/qwen3-coder:30b"));
        assert_ne!(routes[0].endpoint, routes[1].endpoint);
        assert_eq!(routes[0].quota, Allowance::Unknown);
        assert_eq!(routes[0].fit, Fit::Unknown);
        assert_eq!(routes[0].sandbox, Sandbox::WorkspaceWrite);
        assert_eq!(routes[0].supported_sandboxes,
            Some(BTreeSet::from([Sandbox::ReadOnly, Sandbox::WorkspaceWrite])));
        assert!(!routes[0].supports_approvals);
        assert_eq!(routes[0].tier, CapabilityTier::General);
        assert_eq!(routes[0].effort, "default");
        assert!(opencode_local_routes(&catalog, "p-local", now + 60_000).is_empty());
    }

    #[test]
    fn local_opencode_profiles_share_only_the_same_verified_endpoint_pool() {
        let now = 1_800_000_000_000_i64;
        let model = |endpoint: &str| crate::auto_opencode::LocalModel {
            provider_id:"local".into(), model:"local/gpt-oss-120b".into(),
            endpoint:endpoint.into(), context_limit:Some(32_000), toolcall:true,
            reasoning:true, variants:vec![], is_default:true,
        };
        let catalog = |endpoint: &str| crate::auto_opencode::LocalCatalog {
            observed_ms:now, expires_ms:now + 60_000, models:vec![model(endpoint)],
        };
        let a = opencode_local_routes(&catalog("http://127.0.0.1:47811/v1"), "profile-a", now);
        let b = opencode_local_routes(&catalog("http://127.0.0.1:47811/v1"), "profile-b", now);
        let alias = opencode_local_routes(&catalog("http://127.0.0.1:47811/other"), "profile-c", now);
        let numeric = opencode_local_routes(&catalog("http://127.0.0.1:8080/v1"), "profile-d", now);
        let padded = opencode_local_routes(&catalog("http://127.0.0.1:08080/v1"), "profile-e", now);
        let c = opencode_local_routes(&catalog("http://127.0.0.1:47812/v1"), "profile-b", now);
        assert_eq!(a[0].pool_id, b[0].pool_id);
        assert_eq!(a[0].pool_id, alias[0].pool_id);
        assert_eq!(numeric[0].pool_id, padded[0].pool_id,
            "equivalent numeric ports must share one unknown-draw pool");
        assert_ne!(a[0].pool_id, c[0].pool_id);
        assert!(!a[0].pool_id.contains("127.0.0.1"), "durable pool keys should not copy endpoint URLs");
    }

    #[test]
    fn codex_catalog_preserves_reported_models_and_efforts_without_cost_or_tier() {
        let payload = json!({"data":[
            {"model":"gpt-6-astra","displayName":"GPT-6 Astra","isDefault":true,"hidden":false,
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"}],
             "inputModalities":["text","image"],"description":"secret-description-sentinel","cost":999},
            {"model":"gpt-6-sol","isDefault":false,"hidden":false,
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}],
             "inputModalities":["text"]},
            {"model":"hidden-model","isDefault":false,"hidden":true,
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]},
            {"model":"gpt-5.6-sol","isDefault":false,"hidden":false,"upgrade":"gpt-6-sol","modelSpecialty":null,
             "defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"}]},
            {"model":"cyber-model","isDefault":false,"hidden":false,"upgrade":null,"modelSpecialty":"cyber",
             "defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"}]}
        ],"nextCursor":null});
        let catalog = parse_codex_catalog(&payload, 1000).unwrap();
        assert_eq!(catalog.models.len(), 4);
        assert_eq!(catalog.models[2].upgrade.as_deref(), Some("gpt-6-sol"), "the typed successor is kept");
        assert_eq!(catalog.models[3].specialty.as_deref(), Some("cyber"));
        assert!(catalog.models[0].upgrade.is_none() && catalog.models[0].specialty.is_none());
        assert!(parse_codex_catalog(&json!({"data":[{"model":"a","upgrade":"bad;id","supportedReasoningEfforts":[]}]}), 1).is_err(),
            "a malformed successor is schema drift, not a route");
        assert_eq!(catalog.models[0].model, "gpt-6-astra");
        assert_eq!(catalog.models[0].display_name.as_deref(), Some("GPT-6 Astra"));
        assert_eq!(catalog.models[1].display_name, None);
        assert_eq!(serde_json::to_value(&catalog).unwrap()["models"][0]["displayName"], "GPT-6 Astra");
        let old = json!({"model":"old-id","efforts":[],"default_effort":null,"is_default":false,"modalities":[]});
        assert!(serde_json::from_value::<DiscoveredModel>(old).unwrap().display_name.is_none());
        assert_eq!(catalog.models[0].efforts, vec!["low", "medium"]);
        assert_eq!(catalog.models[0].default_effort.as_deref(), Some("medium"));
        assert!(catalog.models[0].is_default);
        assert_eq!(catalog.models[0].modalities, vec!["text", "image"]);
        assert!(!serde_json::to_string(&catalog)
            .unwrap()
            .contains("secret-description-sentinel"));
        assert!(!serde_json::to_string(&catalog).unwrap().contains("999"));
    }

    #[test]
    fn invalid_display_names_fall_back_without_invalidating_launch_ids() {
        for label in [json!(""), json!("a".repeat(121)), json!("bad\nlabel"), json!(42)] {
            let catalog = parse_codex_catalog(&json!({"data":[{"model":"exact-sol",
                "displayName":label,"supportedReasoningEfforts":[]}]}), 1000).unwrap();
            assert_eq!(catalog.models[0].model, "exact-sol");
            assert!(catalog.models[0].display_name.is_none());
        }
    }

    #[test]
    fn malformed_or_unsupported_catalog_cannot_create_a_route() {
        let invalid = [
            json!({"data":{}}),
            json!({"data":[{"model":"good","hidden":false,"supportedReasoningEfforts":"medium"}]}),
            json!({"data":[{"model":"good","hidden":false,"defaultReasoningEffort":"ultra","supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]}),
            json!({"data":[{"model":"bad;command","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]}),
            json!({"data":[{"model":"dup","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]},{"model":"dup","hidden":false,"supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]}),
        ];
        for value in invalid {
            assert!(parse_codex_catalog(&value, 1000).is_err(), "{value}");
        }
    }

    #[test]
    fn codex_tool_inventory_retains_only_connected_exact_tools_without_descriptions() {
        let raw = json!({"data":[
            {"name":"browser","runtimeStatus":"connected","toolsError":null,
             "tools":{"navigate":{"name":"navigate","description":"secret-tool-sentinel","inputSchema":{}}},
             "authStatus":"unsupported"},
            {"name":"offline","runtimeStatus":"failed","toolsError":"failed",
             "tools":{"navigate":{"name":"navigate","inputSchema":{}}},"authStatus":"unknown"},
            {"name":"loggedout","runtimeStatus":"connected","toolsError":null,
             "tools":{"navigate":{"name":"navigate","inputSchema":{}}},"authStatus":"notLoggedIn"}
        ],"nextCursor":null});
        let catalog = parse_codex_tools(&raw, 1_000).unwrap();
        assert_eq!(catalog.tools, BTreeSet::from(["browser/navigate".to_string()]));
        assert_eq!(catalog.expires_ms, 61_000);
        assert!(!serde_json::to_string(&catalog).unwrap().contains("secret-tool-sentinel"));
    }

    #[test]
    fn codex_tool_inventory_rejects_partial_or_malformed_claims() {
        for raw in [
            json!({"data":[],"nextCursor":"more"}),
            json!({"data":[{"name":"browser","runtimeStatus":"connected","toolsError":null,"tools":{"bad;name":{"name":"bad;name"}}}],"nextCursor":null}),
            json!({"data":[{"name":"browser","runtimeStatus":"connected","toolsError":null,"tools":{"navigate":{"name":"other"}}}],"nextCursor":null}),
        ] {
            assert!(parse_codex_tools(&raw, 1_000).is_err(), "{raw}");
        }
    }

    fn browser_tools() -> ToolCatalog {
        parse_codex_tools(&json!({"data":[{"name":"browser","runtimeStatus":"connected",
            "authStatus":"unsupported","toolsError":null,"tools":{"navigate":{"name":"navigate"}}}],"nextCursor":null}), 1_000).unwrap()
    }

    fn unit(id: &str, min_tier: CapabilityTier, tools: &[&str]) -> crate::auto_select::WorkUnit {
        crate::auto_select::WorkUnit { id:id.into(), min_tier,
            required_tools:tools.iter().map(|tool| tool.to_string()).collect(), context_needed:0,
            requires_approvals:false, min_sandbox:Sandbox::WorkspaceWrite,
            max_sandbox:Sandbox::WorkspaceWrite, allowed_profiles:BTreeSet::from(["system-codex".into()]),
            pinned_route:None, preferred_harness:None, task_class:None, execution_budget_ms:None }
    }

    /// The answers of `auto.models.list` shared with the app (`phone/src/screens/models`): the
    /// pinned Codex's own `model/list` as an account's recorded list, an account whose list
    /// was never read, and Claude Code's documented aliases, at a fixed clock. Regenerate with
    /// `OVERSEER_WRITE_VECTORS=1 cargo test -p overseerd model_list_vectors`.
    fn model_list_vectors() -> Value {
        const AT: i64 = 1_790_000_000_000;
        let pinned = "fixtures/codex-models/model-list-0.179.0.json";
        let raw: Value = serde_json::from_str(include_str!(
            "../../fixtures/codex-models/model-list-0.179.0.json")).unwrap();
        let codex = parse_codex_catalog(&raw, AT).unwrap();
        json!({"spec": "docs/rfcs/phone-remote-protocol.md", "method": "auto.models.list", "vectors": [
            {"name": "codex", "from": pinned, "params": {"profile_id": "system-codex"},
             "result": account_model_list("system-codex", "codex", Some(codex), AT)},
            {"name": "codex-not-read", "from": Value::Null, "params": {"profile_id": "system-codex"},
             "result": account_model_list("system-codex", "codex", None, AT)},
            {"name": "claude", "from": "daemon/route-models.json", "params": {"profile_id": "system-claude"},
             "result": account_model_list("system-claude", "claude", None, AT)},
        ]})
    }

    #[test]
    fn model_list_vectors_match_the_shared_file() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../protocol/vectors/models.json");
        let text = serde_json::to_string_pretty(&model_list_vectors()).unwrap() + "\n";
        if std::env::var_os("OVERSEER_WRITE_VECTORS").is_some() {
            std::fs::write(&path, &text).unwrap();
        }
        let on_disk = std::fs::read_to_string(&path).expect("protocol/vectors/models.json (regenerate with OVERSEER_WRITE_VECTORS=1)");
        assert_eq!(on_disk, text, "the shared model lists changed; the app's menus must change with them");
    }

    /// An account's model list as every surface offers it: Codex's is its own `model/list`
    /// with each model's own efforts (the old models it still lists included: the owner may
    /// pick one by hand, route picking never does); Claude Code's is its documented aliases.
    #[test]
    fn an_accounts_model_list_is_its_tools_own() {
        let raw: Value = serde_json::from_str(include_str!(
            "../../fixtures/codex-models/model-list-0.179.0.json")).unwrap();
        let listed: Vec<&str> = raw["data"].as_array().unwrap().iter().filter(|m| m["hidden"] != true)
            .map(|m| m["model"].as_str().unwrap()).collect();
        let codex = account_model_list("work", "codex", Some(parse_codex_catalog(&raw, 1_000).unwrap()), 2_000);
        let models = codex["catalog"]["models"].as_array().unwrap();
        assert_eq!(models.iter().map(|m| m["model"].as_str().unwrap()).collect::<Vec<_>>(), listed, "every listed model, in the list's order");
        for (model, from) in models.iter().zip(raw["data"].as_array().unwrap().iter().filter(|m| m["hidden"] != true)) {
            let own: Vec<&str> = from["supportedReasoningEfforts"].as_array().unwrap().iter().map(|e| e["reasoningEffort"].as_str().unwrap()).collect();
            assert_eq!(model["efforts"], json!(own), "{}", model["model"]);
            assert_eq!(model["displayName"], from["displayName"]);
            assert_eq!(model["is_default"], from["isDefault"]);
        }
        assert_eq!((codex["profile_id"].as_str(), codex["fresh"].as_bool(), &codex["efforts"]), (Some("work"), Some(true), &json!([])));
        assert_eq!(account_model_list("work", "codex", Some(parse_codex_catalog(&raw, 1_000).unwrap()), 301_000)["fresh"], false, "a list read over five minutes ago is still the account's list");
        let unread = account_model_list("work", "codex", None, 2_000);
        assert!(unread["catalog"].is_null() && unread["fresh"] == false && unread["efforts"] == json!([]), "{unread}");

        let claude = account_model_list("system-claude", "claude", None, 2_000);
        let aliases = claude["catalog"]["models"].as_array().unwrap();
        assert_eq!(aliases.iter().map(|m| m["model"].as_str().unwrap()).collect::<Vec<_>>(), vec!["haiku", "sonnet", "opus"]);
        let levels = json!(crate::adapters::CLAUDE_EFFORTS);
        assert!(aliases.iter().all(|m| m["efforts"] == levels && m["is_default"] == false && m.get("displayName").is_none()), "{claude}");
        assert_eq!((claude["fresh"].as_bool(), &claude["efforts"]), (Some(true), &levels));
        for (name, prior) in &crate::route_models::get().claude.aliases {
            assert!(crate::adapters::CLAUDE_EFFORTS.contains(&prior.effort.as_str()), "route picking runs {name} at a level Claude Code takes");
        }
        // OpenCode and anything else: no list the daemon holds.
        assert!(account_model_list("system-opencode", "opencode", None, 2_000)["catalog"].is_null());
    }

    /// The owner's decision: route picking reads the pinned Codex's own
    /// `model/list` (fixtures/codex-models, recorded from its bundled catalog), offers no GPT
    /// below 6, and gpt-6-luna joins as the cheap low-effort option.
    #[test]
    fn the_pinned_codex_catalog_becomes_the_refreshed_route_list() {
        use crate::auto_select::select;
        let raw: Value = serde_json::from_str(include_str!(
            "../../fixtures/codex-models/model-list-0.179.0.json")).unwrap();
        let catalog = parse_codex_catalog(&raw, 1_000).unwrap();
        assert!(catalog.models.iter().any(|m| m.model == "gpt-5.6-luna"), "the catalog still lists the old models");
        let routes = codex_auto_routes(&catalog, &browser_tools(), None, "system-codex", 1_000);
        let mut offered = routes.iter().map(|r| (r.model.as_str(), r.effort.as_str(), r.tier)).collect::<Vec<_>>();
        offered.sort();
        assert_eq!(offered, vec![
            ("gpt-6-astra", "high", CapabilityTier::Frontier),
            ("gpt-6-luna", "low", CapabilityTier::Light),
            ("gpt-6-sol", "medium", CapabilityTier::General),
            ("gpt-6.1-terra", "low", CapabilityTier::Light),
            ("gpt-6.2-astra", "high", CapabilityTier::Frontier),
            ("gpt-6.2-sol", "medium", CapabilityTier::General),
            ("gpt-6.3-astra", "high", CapabilityTier::Frontier),
        ]);
        assert!(routes.iter().all(|r| !r.model.starts_with("gpt-5")), "under 6 has no reason to use now");
        assert!(routes.iter().all(|r| r.expected_cost.is_some() && r.quota == Allowance::Unknown
            && r.context_limit.is_none() && r.fit == Fit::Unknown));
        assert_eq!(routes.iter().filter(|r| r.recommended_default).map(|r| r.model.as_str()).collect::<Vec<_>>(),
            vec!["gpt-6.3-astra"], "the catalog's own default");
        let pick = |unit| select(&unit, &routes).selected;
        assert_eq!(pick(unit("browser-check", CapabilityTier::Light, &["browser/navigate"])).as_deref(),
            Some("system-codex/gpt-6-luna/low"), "a bounded check goes to the cheapest fit");
        assert_eq!(pick(unit("routine-edit", CapabilityTier::General, &[])).as_deref(),
            Some("system-codex/gpt-6.2-sol/medium"), "everyday work stays on Sol, not on the catalog's dearer default");
        let light = select(&unit("browser-check", CapabilityTier::Light, &[]), &routes);
        assert_eq!(light.basis.as_deref(), Some("lowest_rate_in_tier"), "the decision says the rate decided");
        assert_eq!(select(&unit("diagnosis", CapabilityTier::Frontier, &[]), &routes).basis.as_deref(), Some("lowest_rate_in_tier"),
            "GPT-6.3 Astra's published rate is below GPT-6 Astra's");
        assert_eq!(pick(unit("diagnosis", CapabilityTier::Frontier, &[])).as_deref(),
            Some("system-codex/gpt-6.3-astra/high"), "of the Astras at the same rate, the catalog's default");
        let without_luna: Vec<_> = routes.iter().filter(|r| r.model != "gpt-6-luna").cloned().collect();
        assert_eq!(select(&unit("browser-check", CapabilityTier::Light, &[]), &without_luna).selected.as_deref(),
            Some("system-codex/gpt-6.1-terra/low"), "the next cheapest light route");
        let mut long = unit("long", CapabilityTier::General, &[]);
        long.context_needed = 1;
        assert!(select(&long, &routes).selected.is_none(), "unknown context limit must not satisfy a positive requirement");
    }

    #[test]
    fn a_model_the_table_does_not_name_joins_only_through_the_catalogs_typed_fields() {
        let model = |name: &str, upgrade: Option<&str>, is_default: bool, specialty: Option<&str>| json!({
            "model":name,"hidden":false,"isDefault":is_default,"upgrade":upgrade,"modelSpecialty":specialty,
            "defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"}]});
        let catalog = parse_codex_catalog(&json!({"data":[
            model("gpt-6-luna", Some("gpt-7-luna"), false, None),
            model("gpt-7-luna", None, false, None),
            model("gpt-7-sol", None, true, None),
            model("gpt-7-mystery", None, false, None),
            model("gpt-7-cyber", None, false, Some("cyber")),
            model("gpt-5.9-sol", None, false, None),
        ],"nextCursor":null}), 1_000).unwrap();
        let routes = codex_auto_routes(&catalog, &browser_tools(), None, "p", 1_000);
        let offered = routes.iter().map(|r| (r.model.as_str(), r.effort.as_str(), r.tier, r.expected_cost.is_some()))
            .collect::<Vec<_>>();
        assert_eq!(offered, vec![
            ("gpt-7-luna", "low", CapabilityTier::Light, false),
            ("gpt-7-sol", "low", CapabilityTier::General, false),
        ], "the successor of a known model takes its tier; the catalog default is general work; \
            the superseded, unknown, specialty and pre-6 models are left out");
        let mut known = catalog.clone();
        known.models.retain(|m| m.model == "gpt-6-luna");
        assert_eq!(codex_auto_routes(&known, &browser_tools(), None, "p", 1_000).len(), 1,
            "a model whose successor is not listed for this account stays");
    }

    #[test]
    fn a_route_without_a_published_rate_goes_after_those_with_one() {
        use crate::auto_select::select;
        let catalog = parse_codex_catalog(&json!({"data":[
            {"model":"gpt-6-sol","hidden":false,"isDefault":false,"upgrade":"gpt-7-sol",
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]},
            {"model":"gpt-7-sol","hidden":false,"isDefault":false,
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]},
            {"model":"gpt-6.2-sol","hidden":false,"isDefault":false,
             "defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}]}
        ],"nextCursor":null}), 1_000).unwrap();
        let routes = codex_auto_routes(&catalog, &browser_tools(), None, "p", 1_000);
        let mut work = unit("edit", CapabilityTier::General, &[]);
        work.allowed_profiles = BTreeSet::from(["p".into()]);
        assert_eq!(select(&work, &routes).selected.as_deref(), Some("p/gpt-6.2-sol/medium"),
            "unknown cost is not free: the priced route goes first");
    }

    /// AUTO-AC-11: a model is offered only at the effort its prior names and
    /// only when the catalog reports that effort. Astra without `high` and
    /// Sol without `medium` yield no route, so frontier work pauses rather
    /// than running at an effort the model does not support.
    #[test]
    fn unsupported_effort_creates_no_route() {
        use crate::auto_select::{select, CapabilityTier, Sandbox, WorkUnit};
        let catalog = parse_codex_catalog(&json!({"data":[
            {"model":"gpt-6-astra","hidden":false,"isDefault":true,"defaultReasoningEffort":"medium",
             "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"}]},
            {"model":"gpt-6-sol","hidden":false,"isDefault":false,"defaultReasoningEffort":"low",
             "supportedReasoningEfforts":[{"reasoningEffort":"low"}]}
        ],"nextCursor":null}), 1_000).unwrap();
        let tools = parse_codex_tools(&json!({"data":[],"nextCursor":null}), 1_000).unwrap();
        assert!(codex_auto_routes(&catalog, &tools, None, "system-codex", 1_000).is_empty());
        let full = parse_codex_catalog(&json!({"data":[
            {"model":"gpt-6-astra","hidden":false,"isDefault":true,"defaultReasoningEffort":"medium",
             "supportedReasoningEfforts":[{"reasoningEffort":"medium"},{"reasoningEffort":"high"}]},
            {"model":"gpt-6-sol","hidden":false,"isDefault":false,"defaultReasoningEffort":"low",
             "supportedReasoningEfforts":[{"reasoningEffort":"low"}]}
        ],"nextCursor":null}), 1_000).unwrap();
        let routes = codex_auto_routes(&full, &tools, None, "system-codex", 1_000);
        assert_eq!(routes.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["system-codex/gpt-6-astra/high"]);
        let work = WorkUnit { id:"unit".into(), min_tier:CapabilityTier::General,
            required_tools:BTreeSet::new(), context_needed:0, requires_approvals:false,
            min_sandbox:Sandbox::WorkspaceWrite, max_sandbox:Sandbox::WorkspaceWrite,
            allowed_profiles:BTreeSet::from(["system-codex".into()]), pinned_route:None,
            preferred_harness:None, task_class:None, execution_budget_ms:None };
        assert_eq!(select(&work, &routes).selected.as_deref(), Some("system-codex/gpt-6-astra/high"),
            "without a supported Sol effort the general unit goes to the capable Astra route");
        assert!(select(&work, &codex_auto_routes(&catalog, &tools, None, "system-codex", 1_000))
            .selected.is_none());
    }

}
