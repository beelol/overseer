//! Scoped, expiring service evidence for automatic route selection.

use crate::auto_select::{Health, Route};
use anyhow::{anyhow, Result};
use rusqlite::params;
use serde_json::Value;

#[derive(Clone, Debug)]
pub enum Scope {
    Provider(String),
    Endpoint {
        provider: String,
        endpoint: String,
    },
    AccountEndpoint {
        profile_id: String,
        provider: String,
        endpoint: String,
    },
    Route(String),
    Host,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Signal {
    PublicHealthy,
    PublicIncident,
    RouteSuccess,
    EndpointFailure,
    AuthenticationFailure,
    Throttled,
    HostOffline,
}

#[derive(Clone, Debug)]
pub struct Observation {
    pub scope: Scope,
    pub signal: Signal,
    pub observed_ms: i64,
    pub expires_ms: i64,
}

/// Normalize only the public component that corresponds to a supported
/// harness route. Status pages are advisory and never authorize an account.
pub fn parse_public_status(value: &Value, provider: &str, observed_ms: i64) -> Result<Observation> {
    let (required, endpoint): (&[&str], &str) = match provider {
        "openai" => (&["CLI", "Codex API"], "codex"),
        "anthropic" => (&["Claude Code"], "claude-code"),
        _ => return Err(anyhow!("unsupported public status provider")),
    };
    let components = value.get("components").and_then(Value::as_array)
        .filter(|items| items.len() <= 128)
        .ok_or_else(|| anyhow!("public status components unavailable"))?;
    let mut found = std::collections::BTreeSet::new();
    let mut incident = false;
    for component in components {
        let Some(name) = component.get("name").and_then(Value::as_str) else { continue };
        if !required.contains(&name) { continue; }
        if !found.insert(name) { return Err(anyhow!("duplicate public status component")); }
        match component.get("status").and_then(Value::as_str) {
            Some("operational") => {}
            Some("degraded_performance" | "partial_outage" | "major_outage" | "under_maintenance") => incident = true,
            _ => return Err(anyhow!("unsupported public status component state")),
        }
    }
    if found.len() != required.len() {
        return Err(anyhow!("required public status component unavailable"));
    }
    Ok(Observation { scope: Scope::Endpoint {provider:provider.into(), endpoint:endpoint.into()},
        signal:if incident {Signal::PublicIncident} else {Signal::PublicHealthy},
        observed_ms, expires_ms:observed_ms.saturating_add(60_000) })
}

/// One endpoint: the same name, or for a verified local listener the same
/// loopback port (another path on it is the same upstream).
pub fn same_endpoint(left: &str, right: &str) -> bool {
    left == right || matches!((crate::auto_opencode::verified_loopback_port(left),
        crate::auto_opencode::verified_loopback_port(right)), (Some(a), Some(b)) if a == b)
}

/// Direct, scope-matched observations may exclude a route. Public status is
/// advisory only: an incident degrades ranking, and green never clears a
/// separate account quota or authentication block.
pub fn evaluate(route: &Route, observations: &[Observation], now_ms: i64) -> Health {
    let mut direct: Option<(i64, u8, Health)> = None;
    let mut provider_status: Option<(i64, Signal)> = None;
    // A successful turn clears earlier direct failures for this route even
    // after its short Healthy signal expires. Otherwise a long Retry-After
    // would falsely reappear after a proven recovery.
    let recovered_at = observations.iter()
        .filter(|observation| matches!(&observation.scope, Scope::Route(id) if id == &route.id)
            && observation.signal == Signal::RouteSuccess
            && observation.expires_ms > observation.observed_ms
            && observation.observed_ms <= now_ms)
        .map(|observation| observation.observed_ms)
        .max();
    for observation in observations {
        if observation.expires_ms <= observation.observed_ms
            || observation.observed_ms > now_ms
            || observation.expires_ms <= now_ms
        {
            continue;
        }
        let matching = match (&observation.scope, observation.signal) {
            (Scope::Provider(provider), Signal::PublicHealthy | Signal::PublicIncident)
                if provider == &route.provider =>
            {
                if provider_status
                    .as_ref()
                    .is_none_or(|(at, _)| *at <= observation.observed_ms)
                {
                    provider_status = Some((observation.observed_ms, observation.signal));
                }
                None
            }
            (
                Scope::Endpoint { provider, endpoint },
                Signal::PublicHealthy | Signal::PublicIncident,
            ) if provider == &route.provider && endpoint == &route.endpoint => {
                if provider_status
                    .as_ref()
                    .is_none_or(|(at, _)| *at <= observation.observed_ms)
                {
                    provider_status = Some((observation.observed_ms, observation.signal));
                }
                None
            }
            (Scope::Route(id), Signal::RouteSuccess) if id == &route.id => {
                Some((0, Health::Healthy))
            }
            (Scope::Endpoint { provider, endpoint }, Signal::EndpointFailure)
                if same_endpoint(endpoint, &route.endpoint) && (provider == &route.provider
                    || crate::auto_opencode::is_verified_loopback_endpoint(endpoint)) =>
            {
                Some((1, Health::Unavailable))
            }
            (
                Scope::AccountEndpoint {
                    profile_id,
                    provider,
                    endpoint,
                },
                Signal::AuthenticationFailure | Signal::Throttled,
            ) if profile_id == &route.profile_id
                && (provider == &route.provider
                    || crate::auto_opencode::is_verified_loopback_endpoint(endpoint))
                && same_endpoint(endpoint, &route.endpoint) =>
            {
                Some((1, Health::Unavailable))
            }
            (Scope::Host, Signal::HostOffline)
                if !crate::auto_opencode::is_verified_loopback_endpoint(&route.endpoint) =>
            {
                Some((1, Health::Unavailable))
            }
            _ => None,
        };
        if let Some((priority, health)) = matching {
            if priority == 1 && recovered_at.is_some_and(|at| observation.observed_ms <= at) {
                continue;
            }
            let candidate = (observation.observed_ms, priority, health);
            if direct
                .as_ref()
                .is_none_or(|previous| (previous.0, previous.1) <= (candidate.0, candidate.1))
            {
                direct = Some(candidate);
            }
        }
    }
    let public_incident = provider_status.is_some_and(|(_, signal)| signal == Signal::PublicIncident);
    match direct {
        Some((_, _, health)) => health,
        None if public_incident => Health::Degraded,
        None => Health::Unknown,
    }
}

/// Read scoped, normalized local run outcomes. Message text is not used
/// to infer allowance or persisted in this health view. Public status and
/// a direct kernel network-down error are the only host-wide connectivity
/// signal accepted here; destination-specific failures stay endpoint-scoped.
pub fn recent_local_observations(
    store: &crate::store::Store,
    now_ms: i64,
) -> Result<Vec<Observation>> {
    const RECENT_MS: i64 = 60_000;
    // A provider may ask us to wait longer than the transient default. Only
    // bounded, structured retry timing can extend the local health window.
    const MAX_RETRY_AFTER_MS: i64 = 24 * 60 * 60 * 1000;
    let since = now_ms.saturating_sub(MAX_RETRY_AFTER_MS);
    let mut observations = Vec::new();
    // Keep the newest still-active failure for each observed route/class,
    // rather than the newest N failures globally. A burst on another route
    // must not hide an older, longer structured cooldown.
    let mut errors = store.conn.prepare(
        "WITH candidates AS (
            SELECT e.seq,e.ts,e.payload,r.profile_id,r.harness,r.model,r.launch,
                CASE WHEN json_valid(e.payload) THEN json_extract(e.payload,'$.class') END AS class,
                CASE WHEN json_valid(e.payload) THEN json_extract(e.payload,'$.retry_after_ms') END AS retry_ms,
                CASE WHEN json_valid(r.launch) THEN json_extract(r.launch,'$.auto_local_endpoint') END AS local_endpoint
            FROM events e JOIN runs r ON r.id=e.run_id
            WHERE e.kind='error' AND e.source='harness' AND e.ts>=?1 AND e.ts<=?2
        ), ranked AS (
            SELECT ts,payload,profile_id,harness,model,launch,
                ROW_NUMBER() OVER (PARTITION BY profile_id,harness,model,local_endpoint,class
                    ORDER BY ts DESC,seq DESC) AS n
            FROM candidates
            WHERE class IN ('rate_limit','auth','service_unavailable','network','host_offline')
              AND ts + CASE WHEN class IN ('rate_limit','service_unavailable','network')
                    AND typeof(retry_ms)='integer' AND retry_ms BETWEEN 1 AND 86400000
                    THEN retry_ms ELSE 60000 END > ?2
        )
        SELECT ts,payload,profile_id,harness,model,launch FROM ranked WHERE n=1",
    )?;
    let rows = errors.query_map(params![since, now_ms], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    for item in rows {
        let (at, payload, profile, harness, model, launch) = item?;
        let Some(profile) = profile else { continue };
        let Some((provider, endpoint)) = observed_route_endpoint(&harness,
            model.as_deref(), launch.as_deref()) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&payload) else {
            continue;
        };
        let signal = match value.get("class").and_then(Value::as_str) {
            Some("rate_limit") => Signal::Throttled,
            Some("auth") => Signal::AuthenticationFailure,
            Some("service_unavailable" | "network") => Signal::EndpointFailure,
            Some("host_offline") => Signal::HostOffline,
            _ => continue,
        };
        let scope = if matches!(signal, Signal::HostOffline) {
            Scope::Host
        } else if matches!(signal, Signal::EndpointFailure) {
            Scope::Endpoint {
                provider: provider.clone(),
                endpoint: endpoint.clone(),
            }
        } else {
            Scope::AccountEndpoint {
                profile_id: profile,
                provider,
                endpoint,
            }
        };
        observations.push(Observation {
            scope,
            signal,
            observed_ms: at,
            expires_ms: at.saturating_add(
                value.get("retry_after_ms").and_then(Value::as_i64)
                    .filter(|ms| (1..=MAX_RETRY_AFTER_MS).contains(ms))
                    .filter(|_| matches!(signal, Signal::Throttled | Signal::EndpointFailure))
                    .unwrap_or(RECENT_MS)),
        });
    }
    // Keep completed turns for the maximum failure window so an expired
    // Healthy signal can still cancel an earlier active cooldown.
    let mut successes = store.conn.prepare(
        "WITH ranked AS (
            SELECT ended_ms,profile_id,model,effort,
                ROW_NUMBER() OVER (PARTITION BY profile_id,model,effort
                    ORDER BY ended_ms DESC,id DESC) AS n
            FROM runs WHERE status='completed' AND ended_ms>=?1 AND ended_ms<=?2
        )
        SELECT ended_ms,profile_id,model,effort FROM ranked WHERE n=1",
    )?;
    let rows = successes.query_map(params![since, now_ms], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
        ))
    })?;
    for item in rows {
        let (at, Some(profile), Some(model), Some(effort)) = item? else {
            continue;
        };
        observations.push(Observation {
            scope: Scope::Route(format!("{profile}/{model}/{effort}")),
            signal: Signal::RouteSuccess,
            observed_ms: at,
            expires_ms: at.saturating_add(RECENT_MS),
        });
    }
    Ok(observations)
}

/// An endpoint whose newest structured failure has passed its cooldown with
/// no completed run on that endpoint since. The RFC allows one shared
/// recovery check there, not a stampede: the next unit on it is that check.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveringEndpoint {
    pub provider: String,
    pub endpoint: String,
    pub failed_ms: i64,
}

pub fn recovering_endpoints(store: &crate::store::Store, now_ms: i64) -> Result<Vec<RecoveringEndpoint>> {
    const MAX_RETRY_AFTER_MS: i64 = 24 * 60 * 60 * 1000;
    let since = now_ms.saturating_sub(MAX_RETRY_AFTER_MS);
    let mut failures = store.conn.prepare(
        "SELECT e.ts,e.payload,r.harness,r.model,r.launch FROM events e JOIN runs r ON r.id=e.run_id
         WHERE e.kind='error' AND e.source='harness' AND e.ts>=?1 AND e.ts<=?2
           AND json_valid(e.payload)
           AND json_extract(e.payload,'$.class') IN ('service_unavailable','network')
         ORDER BY e.ts DESC,e.seq DESC LIMIT 500")?;
    let mut newest: std::collections::BTreeMap<(String, String), i64> = Default::default();
    let rows = failures.query_map(params![since, now_ms], |row| Ok((row.get::<_, i64>(0)?,
        row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<String>>(3)?,
        row.get::<_, Option<String>>(4)?)))?;
    for item in rows {
        let (at, payload, harness, model, launch) = item?;
        let Some(key) = observed_route_endpoint(&harness, model.as_deref(), launch.as_deref()) else { continue };
        let Ok(value) = serde_json::from_str::<Value>(&payload) else { continue };
        let cooldown = value.get("retry_after_ms").and_then(Value::as_i64)
            .filter(|ms| (1..=MAX_RETRY_AFTER_MS).contains(ms)).unwrap_or(60_000);
        // Only the newest failure per endpoint decides; one still cooling
        // down keeps the route unavailable through `evaluate` instead.
        if newest.contains_key(&key) { continue; }
        newest.insert(key, if at.saturating_add(cooldown) <= now_ms { at } else { i64::MIN });
    }
    let mut recovering = Vec::new();
    for ((provider, endpoint), failed_ms) in newest {
        if failed_ms == i64::MIN { continue; }
        let mut completed = store.conn.prepare(
            "SELECT harness,model,launch FROM runs WHERE status='completed' AND ended_ms>?1
             ORDER BY ended_ms DESC LIMIT 500")?;
        let recovered = completed.query_map(params![failed_ms], |row| Ok((row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?)))?
            .filter_map(Result::ok)
            .any(|(harness, model, launch)| observed_route_endpoint(&harness, model.as_deref(),
                launch.as_deref()) == Some((provider.clone(), endpoint.clone())));
        if !recovered {
            recovering.push(RecoveringEndpoint { provider, endpoint, failed_ms });
        }
    }
    Ok(recovering)
}

/// Is a recovery check already under way on this endpoint: a run on it
/// created since the failure that may still be working, or an Auto launch
/// admitted since then that has no run yet? The requesting parent itself is
/// not a competing check.
pub fn endpoint_recovery_in_flight(conn: &rusqlite::Connection, recovering: &RecoveringEndpoint,
    except_run: Option<&str>) -> Result<bool> {
    let key = Some((recovering.provider.clone(), recovering.endpoint.clone()));
    let mut runs = conn.prepare(
        "SELECT r.id,r.harness,r.model,r.launch FROM runs r WHERE r.created_ms>=?1
           AND (r.status IN ('queued','starting','running','waiting_for_user')
             OR EXISTS(SELECT 1 FROM turns t WHERE t.run_id=r.id AND t.status='running' AND t.ended_ms IS NULL))
         LIMIT 500")?;
    let busy = runs.query_map(params![recovering.failed_ms], |row| Ok((row.get::<_, String>(0)?,
        row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, Option<String>>(3)?)))?
        .filter_map(Result::ok)
        .any(|(id, harness, model, launch)| Some(id.as_str()) != except_run
            && observed_route_endpoint(&harness, model.as_deref(), launch.as_deref()) == key);
    if busy { return Ok(true); }
    let mut intents = conn.prepare(
        "SELECT p.harness FROM auto_launch_intents i JOIN profiles p
            ON p.id=substr(i.route_id,1,instr(i.route_id,'/')-1)
         WHERE i.created_ms>=?1 AND i.phase='preparing'
           AND NOT EXISTS(SELECT 1 FROM managed_work_units m WHERE m.work_unit_id=i.work_unit_id)
         LIMIT 500")?;
    let pending = intents.query_map(params![recovering.failed_ms], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .any(|harness| fixed_harness_endpoint(match harness.as_str() { "codex" => "codex-app", other => other })
            .map(|(p, e)| (p.to_string(), e.to_string())) == key);
    Ok(pending)
}

fn fixed_harness_endpoint(harness: &str) -> Option<(&'static str, &'static str)> {
    match harness {
        "codex" | "codex-app" => Some(("openai", "codex")),
        "claude" => Some(("anthropic", "claude-code")),
        _ => None,
    }
}

fn observed_route_endpoint(harness: &str, model: Option<&str>, launch: Option<&str>)
    -> Option<(String, String)> {
    if let Some((provider, endpoint)) = fixed_harness_endpoint(harness) {
        return Some((provider.into(), endpoint.into()));
    }
    if harness != "opencode" { return None; }
    let launch: Value = serde_json::from_str(launch?).ok()?;
    if launch["auto_selected"] != true { return None; }
    let endpoint = launch["auto_local_endpoint"].as_str()?;
    if !crate::auto_opencode::is_verified_loopback_endpoint(endpoint) { return None; }
    let (provider, _) = model?.split_once('/')?;
    if provider.is_empty() || provider.len() > 120
        || !provider.bytes().all(|byte| byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.')) { return None; }
    Some((provider.into(), endpoint.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auto_select::{select, Allowance, CapabilityTier, Fit, Sandbox, WorkUnit};
    use std::collections::BTreeSet;

    #[test]
    fn managed_local_error_scopes_to_endpoint_and_blocks_shared_loopback_url() {
        let launch = serde_json::json!({"auto_selected":true,
            "auto_local_endpoint":"http://127.0.0.1:47811/v1"}).to_string();
        assert_eq!(observed_route_endpoint("opencode", Some("local_a/gpt-oss-120b"), Some(&launch)),
            Some(("local_a".into(), "http://127.0.0.1:47811/v1".into())));
        assert!(observed_route_endpoint("opencode", Some("local_a/gpt-oss-120b"),
            Some("{\"auto_selected\":false,\"auto_local_endpoint\":\"http://127.0.0.1:47811/v1\"}")).is_none());
        assert!(observed_route_endpoint("opencode", Some("local_a/gpt-oss-120b"),
            Some("{\"auto_selected\":true,\"auto_local_endpoint\":\"https://api.example.test\"}")).is_none());
        let failure = obs(Scope::Endpoint {provider:"local_a".into(),
            endpoint:"http://127.0.0.1:47811/v1".into()},
            Signal::EndpointFailure, 100, 300);
        let a = route("a", "opencode", "local_a", "http://127.0.0.1:47811/v1", "p");
        let same_url = route("same-url", "opencode", "local_b", "http://127.0.0.1:47811/v1", "p");
        let independent = route("independent", "opencode", "local_b", "http://127.0.0.1:47812/v1", "p");
        assert_eq!(evaluate(&a, &[failure.clone()], 200), Health::Unavailable);
        assert_eq!(evaluate(&same_url, &[failure.clone()], 200), Health::Unavailable);
        assert_eq!(evaluate(&independent, &[failure], 200), Health::Unknown);
        let throttled = obs(Scope::AccountEndpoint {profile_id:"p".into(),
            provider:"local_a".into(), endpoint:"http://127.0.0.1:47811/v1".into()},
            Signal::Throttled, 100, 300);
        assert_eq!(evaluate(&same_url, &[throttled.clone()], 200), Health::Unavailable);
        assert_eq!(evaluate(&independent, &[throttled], 200), Health::Unknown);
    }

    /// AUTO-AC-19: a model-turn failure on one local listener excludes an
    /// OpenCode route that reaches the same listener through another path
    /// (the same failed upstream), for endpoint failures and account-scoped
    /// throttling alike, and for the shared recovery check. Another port is
    /// independent.
    #[test]
    fn a_path_alias_of_a_failed_local_listener_does_not_evade_its_exclusion() {
        let failure = obs(Scope::Endpoint {provider:"local_a".into(),
            endpoint:"http://127.0.0.1:47811/v1".into()}, Signal::EndpointFailure, 100, 300);
        let alias = route("alias", "opencode", "local_b", "http://127.0.0.1:47811/openai/v1", "p");
        let independent = route("independent", "opencode", "local_b", "http://127.0.0.1:47812/v1", "p");
        assert_eq!(evaluate(&alias, &[failure.clone()], 200), Health::Unavailable);
        assert_eq!(evaluate(&independent, &[failure], 200), Health::Unknown);
        let throttled = obs(Scope::AccountEndpoint {profile_id:"p".into(), provider:"local_a".into(),
            endpoint:"http://127.0.0.1:47811/v1".into()}, Signal::Throttled, 100, 300);
        assert_eq!(evaluate(&alias, &[throttled.clone()], 200), Health::Unavailable);
        assert_eq!(evaluate(&independent, &[throttled], 200), Health::Unknown);
        // A remote endpoint is compared by its exact name, as before.
        let remote = obs(Scope::Endpoint {provider:"openai".into(), endpoint:"codex".into()},
            Signal::EndpointFailure, 100, 300);
        assert_eq!(evaluate(&alias, &[remote], 200), Health::Unknown);
        assert!(same_endpoint("http://127.0.0.1:47811/v1", "http://127.0.0.1:47811/openai/v1"));
        assert!(!same_endpoint("http://127.0.0.1:47811/v1", "http://127.0.0.1:47812/v1"));
        assert!(same_endpoint("codex", "codex") && !same_endpoint("codex", "claude-code"));
    }

    #[test]
    fn persisted_managed_local_error_uses_its_selected_endpoint_not_the_harness_name() {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);").unwrap();
        let launch = serde_json::json!({"auto_selected":true,
            "auto_local_endpoint":"http://127.0.0.1:47811/v1"}).to_string();
        store.conn.execute("INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities,launch)
            VALUES('r','t','opencode','p','local_a/gpt-oss-120b','default','w','failed',1000,'r','{}',?1)",
            [&launch]).unwrap();
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1000,'t','r','error','harness','exact',?1)",
            [serde_json::json!({"class":"service_unavailable","message":"secret-endpoint-error"}).to_string()]).unwrap();
        let observations = recent_local_observations(&store, 1100).unwrap();
        assert_eq!(observations.len(), 1);
        let scoped = route("local", "opencode", "local_a", "http://127.0.0.1:47811/v1", "p");
        let independent = route("other", "opencode", "local_b", "http://127.0.0.1:47812/v1", "p");
        assert_eq!(evaluate(&scoped, &observations, 1100), Health::Unavailable);
        assert_eq!(evaluate(&independent, &observations, 1100), Health::Unknown);
        assert!(!format!("{observations:?}").contains("secret-endpoint-error"));

        // Continuity's destination-specific connection class is still only
        // evidence against this endpoint, never a host-wide outage.
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1001,'t','r','error','harness','exact',?1)",
            [serde_json::json!({"class":"network","message":"connection refused"}).to_string()]).unwrap();
        let observations = recent_local_observations(&store, 1100).unwrap();
        assert_eq!(observations.len(), 2);
        assert_eq!(evaluate(&scoped, &observations, 1100), Health::Unavailable);
        assert_eq!(evaluate(&independent, &observations, 1100), Health::Unknown);
    }

    #[test]
    fn structured_retry_after_outlives_the_default_cooldown_without_becoming_quota() {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities)
                VALUES('r','t','codex-app','acct-a','general','medium','w','failed',1000,'r','{}');").unwrap();
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1000,'t','r','error','harness','exact',?1)",
            [serde_json::json!({"class":"rate_limit","message":"429",
                "retry_after_ms":300_000}).to_string()]).unwrap();
        let route = route("acct-a/general/medium", "codex-app", "openai", "codex", "acct-a");
        let later = recent_local_observations(&store, 1000 + 120_000).unwrap();
        assert_eq!(evaluate(&route, &later, 1000 + 120_000), Health::Unavailable);
        assert_eq!(route.quota, Allowance::ObservedNonExhausted,
            "a transient Retry-After is not proof of subscription exhaustion");
        store.conn.execute_batch("INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,ended_ms,title,capabilities)
            VALUES('recovered','t','codex-app','acct-a','general','medium','w','completed',2000,31000,'recovered','{}');").unwrap();
        let after_success_freshness = recent_local_observations(&store, 1000 + 120_000).unwrap();
        assert_eq!(evaluate(&route, &after_success_freshness, 1000 + 120_000), Health::Unknown,
            "an older retry delay must not reblock a route after a successful turn");
        let recovered = recent_local_observations(&store, 1000 + 300_000).unwrap();
        assert_eq!(evaluate(&route, &recovered, 1000 + 300_000), Health::Unknown);
    }

    #[test]
    fn unrelated_error_burst_cannot_hide_an_active_structured_cooldown() {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities)
                VALUES('target','t','codex-app','acct-a','general','medium','w','failed',1000,'target','{}');
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities)
                VALUES('noise','t','claude','acct-b','sonnet','medium','w','failed',1000,'noise','{}');").unwrap();
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1000,'t','target','error','harness','exact',?1)",
            [serde_json::json!({"class":"rate_limit","retry_after_ms":300_000}).to_string()]).unwrap();
        for at in 119_000..119_101 {
            store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
                VALUES(?1,'t','noise','error','harness','exact',?2)",
                params![at, serde_json::json!({"class":"service_unavailable"}).to_string()]).unwrap();
        }
        let route = route("acct-a/general/medium", "codex-app", "openai", "codex", "acct-a");
        let observations = recent_local_observations(&store, 120_000).unwrap();
        assert_eq!(evaluate(&route, &observations, 120_000), Health::Unavailable,
            "unrelated recent errors must not erase an active account cooldown");
    }

    #[test]
    fn unrelated_completions_cannot_restore_a_cooldown_cleared_by_success() {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities)
                VALUES('target','t','codex-app','acct-a','general','medium','w','failed',1000,'target','{}');
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,ended_ms,title,capabilities)
                VALUES('recovered','t','codex-app','acct-a','general','medium','w','completed',2000,31000,'recovered','{}');").unwrap();
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1000,'t','target','error','harness','exact',?1)",
            [serde_json::json!({"class":"rate_limit","retry_after_ms":300_000}).to_string()]).unwrap();
        for n in 0..101 {
            store.conn.execute("INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,ended_ms,title,capabilities)
                VALUES(?1,'t','claude','acct-b','sonnet','medium','w','completed',2000,?2,'noise','{}')",
                params![format!("noise-{n}"), 32_000+n]).unwrap();
        }
        let route = route("acct-a/general/medium", "codex-app", "openai", "codex", "acct-a");
        let observations = recent_local_observations(&store, 120_000).unwrap();
        assert_eq!(evaluate(&route, &observations, 120_000), Health::Unknown,
            "unrelated completions must not restore a cleared older cooldown");
    }

    #[test]
    fn later_route_success_clears_a_long_cooldown_without_claiming_fresh_health_forever() {
        let route = route("codex", "codex-app", "openai", "codex", "acct-a");
        let failure = obs(Scope::AccountEndpoint { profile_id: "acct-a".into(),
            provider: "openai".into(), endpoint: "codex".into() },
            Signal::Throttled, 1_000, 301_000);
        let success = obs(Scope::Route(route.id.clone()), Signal::RouteSuccess, 31_000, 91_000);
        assert_eq!(evaluate(&route, &[failure.clone(), success.clone()], 40_000), Health::Healthy);
        assert_eq!(evaluate(&route, &[failure.clone(), success.clone()], 120_000), Health::Unknown);
        let newer_failure = obs(Scope::AccountEndpoint { profile_id: "acct-a".into(),
            provider: "openai".into(), endpoint: "codex".into() },
            Signal::Throttled, 130_000, 430_000);
        assert_eq!(evaluate(&route, &[failure, success, newer_failure], 140_000), Health::Unavailable);
    }

    #[test]
    fn persisted_kernel_network_down_stops_remote_routes_but_keeps_loopback_eligible() {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
            INSERT INTO runs(id,task_id,harness,profile_id,model,effort,workspace_id,status,created_ms,title,capabilities)
                VALUES('r','t','codex-app','acct-a','general','medium','w','failed',1000,'r','{}');").unwrap();
        store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(1000,'t','r','error','harness','exact',?1)",
            [serde_json::json!({"class":"host_offline","message":"private-network-sentinel"}).to_string()]).unwrap();
        let observations = recent_local_observations(&store, 1100).unwrap();
        assert_eq!(observations.len(), 1);
        let mut codex = route("codex", "codex-app", "openai", "codex", "acct-a");
        let mut claude = route("claude", "claude", "anthropic", "claude-code", "acct-b");
        let mut local = route("local", "opencode", "local", "http://127.0.0.1:47811/v1", "local");
        codex.health = evaluate(&codex, &observations, 1100);
        claude.health = evaluate(&claude, &observations, 1100);
        local.health = evaluate(&local, &observations, 1100);
        assert_eq!(codex.health, Health::Unavailable);
        assert_eq!(claude.health, Health::Unavailable);
        assert_eq!(local.health, Health::Unknown);
        assert_eq!(select(&work(), &[codex, claude, local]).selected.as_deref(), Some("local"));
        assert!(!format!("{observations:?}").contains("private-network-sentinel"));
        assert_eq!(evaluate(&route("later", "claude", "anthropic", "claude-code", "acct-b"),
            &observations, 61_000), Health::Unknown, "host signal must expire");
    }

    #[test]
    fn public_feed_maps_only_codex_cli_and_api_to_advisory_health() {
        let at = 1_800_000_000_000;
        let feed = serde_json::json!({"components":[
            {"name":"Images","status":"major_outage"},
            {"name":"CLI","status":"operational"},
            {"name":"Codex API","status":"degraded_performance"}
        ]});
        let signal = parse_public_status(&feed, "openai", at).unwrap();
        let codex = route("codex", "codex-app", "openai", "codex", "acct-a");
        assert_eq!(evaluate(&codex, &[signal], at), Health::Degraded);
        let mut recovered = feed;
        recovered["components"][2]["status"] = serde_json::json!("operational");
        let green = parse_public_status(&recovered, "openai", at).unwrap();
        let mut exhausted = codex;
        exhausted.quota = Allowance::Exhausted;
        exhausted.health = evaluate(&exhausted, &[green], at);
        assert!(select(&work(), &[exhausted]).selected.is_none(),
            "public green cannot clear an exhausted account");
    }

    #[test]
    fn public_feed_requires_the_relevant_component_and_rejects_drift() {
        let at = 1_800_000_000_000;
        let unrelated = serde_json::json!({"components":[
            {"name":"Claude API (api.anthropic.com)","status":"operational"}
        ]});
        assert!(parse_public_status(&unrelated, "anthropic", at).is_err());
        let incident = serde_json::json!({"components":[
            {"name":"Claude API (api.anthropic.com)","status":"operational"},
            {"name":"Claude Code","status":"major_outage"}
        ]});
        let observation = parse_public_status(&incident, "anthropic", at).unwrap();
        let claude = route("claude", "claude", "anthropic", "claude-code", "acct-a");
        assert_eq!(evaluate(&claude, &[observation], at), Health::Degraded);
        let mut duplicate = incident.clone();
        duplicate["components"].as_array_mut().unwrap().push(
            serde_json::json!({"name":"Claude Code","status":"operational"}));
        assert!(parse_public_status(&duplicate, "anthropic", at).is_err());
        let mut unknown = incident;
        unknown["components"][1]["status"] = serde_json::json!("new_status");
        assert!(parse_public_status(&unknown, "anthropic", at).is_err());
        unknown["components"][1]["status"] = serde_json::json!("under_maintenance");
        let maintenance = parse_public_status(&unknown, "anthropic", at).unwrap();
        assert_eq!(evaluate(&claude, &[maintenance], at), Health::Degraded);
    }

    #[test]
    fn public_incident_softly_prefers_an_independent_unknown_route() {
        let at = 1_800_000_000_000;
        let mut affected = route("a", "codex-app", "openai", "codex", "acct-a");
        let independent = route("b", "claude", "anthropic", "claude-code", "acct-b");
        affected.health = evaluate(&affected,
            &[obs(Scope::Endpoint {provider:"openai".into(), endpoint:"codex".into()},
                Signal::PublicIncident, at, at + 60_000)], at);
        let decision = select(&work(), &[affected, independent]);
        assert_eq!(decision.selected.as_deref(), Some("b"));
        assert!(decision.exclusions.is_empty(), "public incidents must not hard-exclude a route");
    }

    #[test]
    fn a_recent_direct_success_outweighs_a_later_public_page_refresh() {
        let route = route("codex", "codex-app", "openai", "codex", "acct-a");
        let observations = [
            obs(Scope::Route("codex".into()), Signal::RouteSuccess, 150, 250),
            obs(Scope::Endpoint {provider:"openai".into(), endpoint:"codex".into()},
                Signal::PublicIncident, 200, 260),
        ];
        assert_eq!(evaluate(&route, &observations, 210), Health::Healthy,
            "a status fetch time is not proof the incident began after the successful turn");
    }

    fn route(id: &str, harness: &str, provider: &str, endpoint: &str, profile: &str) -> Route {
        Route {
            id: id.into(),
            harness: harness.into(),
            provider: provider.into(),
            endpoint: endpoint.into(),
            profile_id: profile.into(),
            pool_id: profile.into(),
            model: "general".into(),
            resolved_model_version: None,
            effort: "medium".into(),
            tier: CapabilityTier::General,
            tools: BTreeSet::new(),
            context_limit: Some(100_000),
            supports_approvals: true,
            sandbox: Sandbox::WorkspaceWrite,
            supported_sandboxes:None,
            recommended_default: true, expected_cost: None,
            quota: Allowance::ObservedNonExhausted,
            quota_blocks: Vec::new(),
            fit: Fit::Unknown,
            health: Health::Unknown,
            unresolved_quota_pool_identity: false,
            in_flight_pool_claim: false, endpoint_recovery_in_flight:false,
        }
    }

    fn work() -> WorkUnit {
        WorkUnit {
            id: "health-1".into(),
            min_tier: CapabilityTier::General,
            required_tools: BTreeSet::new(),
            context_needed: 0,
            requires_approvals: false,
            min_sandbox: Sandbox::WorkspaceWrite,
            max_sandbox: Sandbox::WorkspaceWrite,
            allowed_profiles: ["acct-a", "acct-b", "local"]
                .into_iter()
                .map(str::to_string)
                .collect(),
            pinned_route: None,
            preferred_harness: None,
            task_class: None,
            execution_budget_ms: None,
        }
    }

    fn obs(scope: Scope, signal: Signal, at: i64, expires: i64) -> Observation {
        Observation {
            scope,
            signal,
            observed_ms: at,
            expires_ms: expires,
        }
    }

    #[test]
    fn green_public_feed_never_clears_exhausted_account() {
        let mut claude = route("claude", "claude", "anthropic", "claude-code", "acct-a");
        claude.quota = Allowance::Exhausted;
        claude.health = evaluate(
            &claude,
            &[obs(
                Scope::Provider("anthropic".into()),
                Signal::PublicHealthy,
                100,
                300,
            )],
            200,
        );
        let decision = select(&work(), &[claude]);
        assert!(decision.selected.is_none());
        assert_eq!(decision.exclusions[0].reason, "quota_exhausted");
    }

    #[test]
    fn unrelated_incident_does_not_affect_route_and_newer_success_outweighs_broad_incident() {
        let claude = route("claude", "claude", "anthropic", "claude-code", "acct-a");
        let unrelated = obs(
            Scope::Provider("openai".into()),
            Signal::PublicIncident,
            100,
            300,
        );
        assert_eq!(evaluate(&claude, &[unrelated], 200), Health::Unknown);
        let other_anthropic_service = obs(
            Scope::Endpoint {
                provider: "anthropic".into(),
                endpoint: "claude-api".into(),
            },
            Signal::PublicIncident,
            100,
            300,
        );
        assert_eq!(
            evaluate(&claude, &[other_anthropic_service], 200),
            Health::Unknown
        );
        let code_incident = obs(
            Scope::Endpoint {
                provider: "anthropic".into(),
                endpoint: "claude-code".into(),
            },
            Signal::PublicIncident,
            100,
            300,
        );
        assert_eq!(evaluate(&claude, &[code_incident], 200), Health::Degraded);
        let incident = obs(
            Scope::Provider("anthropic".into()),
            Signal::PublicIncident,
            100,
            300,
        );
        assert_eq!(
            evaluate(&claude, &[incident.clone()], 200),
            Health::Degraded
        );
        let success = obs(
            Scope::Route("claude".into()),
            Signal::RouteSuccess,
            150,
            300,
        );
        assert_eq!(
            evaluate(&claude, &[incident, success], 200),
            Health::Healthy
        );
    }

    #[test]
    fn endpoint_failure_blocks_both_harnesses_on_one_upstream_but_not_another() {
        let mut a = route("a", "claude", "anthropic", "api.anthropic", "acct-a");
        let mut b = route("b", "opencode", "anthropic", "api.anthropic", "acct-a");
        let mut independent = route(
            "local",
            "opencode",
            "local",
            "http://127.0.0.1:8080/v1",
            "local",
        );
        let failure = obs(
            Scope::Endpoint {
                provider: "anthropic".into(),
                endpoint: "api.anthropic".into(),
            },
            Signal::EndpointFailure,
            100,
            300,
        );
        for item in [&mut a, &mut b, &mut independent] {
            item.health = evaluate(item, &[failure.clone()], 200);
        }
        let decision = select(&work(), &[a, b, independent]);
        assert_eq!(decision.selected.as_deref(), Some("local"));
        assert_eq!(
            decision
                .exclusions
                .iter()
                .filter(|entry| entry.reason == "route_unavailable")
                .count(),
            2
        );
    }

    #[test]
    fn throttling_without_quota_proof_cools_only_its_account_endpoint() {
        let mut throttled = route("throttled", "codex-app", "openai", "codex", "acct-a");
        let independent = route("independent", "codex-app", "openai", "codex", "acct-b");
        let signal = obs(
            Scope::AccountEndpoint {
                profile_id: "acct-a".into(),
                provider: "openai".into(),
                endpoint: "codex".into(),
            },
            Signal::Throttled,
            100,
            160,
        );
        throttled.health = evaluate(&throttled, &[signal.clone()], 120);
        assert_eq!(throttled.quota, Allowance::ObservedNonExhausted);
        assert_eq!(throttled.health, Health::Unavailable);
        assert_eq!(
            evaluate(&independent, &[signal.clone()], 120),
            Health::Unknown
        );
        assert_eq!(evaluate(&throttled, &[signal], 160), Health::Unknown);
        let auth = obs(Scope::AccountEndpoint {profile_id:"acct-a".into(),
            provider:"openai".into(), endpoint:"codex".into()},
            Signal::AuthenticationFailure, 120, 180);
        assert_eq!(evaluate(&throttled, &[auth.clone()], 130), Health::Unavailable);
        assert_eq!(evaluate(&independent, &[auth], 130), Health::Unknown,
            "one account's expired login must not become a provider outage");
    }

    #[test]
    fn offline_host_leaves_verified_loopback_route_eligible() {
        let mut remote = route("remote", "claude", "anthropic", "claude-code", "acct-a");
        let mut local = route(
            "local",
            "opencode",
            "local",
            "http://127.0.0.1:8080/v1",
            "local",
        );
        local.quota = Allowance::NotApplicable;
        let offline = obs(Scope::Host, Signal::HostOffline, 100, 300);
        remote.health = evaluate(&remote, &[offline.clone()], 200);
        local.health = evaluate(&local, &[offline], 200);
        let decision = select(&work(), &[remote, local]);
        assert_eq!(decision.selected.as_deref(), Some("local"));
        assert_eq!(decision.exclusions[0].reason, "route_unavailable");
    }
}
