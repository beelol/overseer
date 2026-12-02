//! The twelve-line semantic classifier (AC-275–286). Given the semantic state of one logical unit
//! — already derived from raw events by the producer — it decides which single notification line
//! announces, or that the unit stays silent. This is the pure decision the owner's standard
//! specifies (`docs/rfcs/audio-lines.md`):
//!
//! - Only top-level logical work announces; child/worker progress and Overseer's own ordinary
//!   turns stay silent, though Overseer's actionable owner needs use the same classifier.
//! - Retry, reconnect, reroute, account fallback and repair stay silent while they can still
//!   resolve the issue.
//! - A specific permission/reply/sign-in need outranks a generic "cannot continue".
//! - Terminal failure and unexpected loss are distinct keys and are never coalesced into a generic
//!   attention line.
//! - Several distinct top-level units with unresolved owner-actionable needs within the coalescing
//!   window announce the plural line; a single Swarm's needs coalesce to its own swarm line.
//!
//! Deriving the semantic state from daemon events (the producer paths) and resolving a key to an
//! audio file ([`crate::audio_pack`]) are separate steps; this module is only the key decision.

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

/// Where a logical unit sits. Only [`Level::TopLevel`] work announces freely.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    TopLevel,
    Child,
    OverseerSelf,
}

/// A semantic transition for one logical unit, after the producer has derived it from raw events.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transition {
    Started,
    Completed,
    NeedsPermission,
    NeedsReply,
    NeedsSignIn,
    CannotContinue,
    Failed,
    StoppedUnexpectedly,
    SwarmInitiated,
    SwarmComplete,
    SwarmNeedsAttention,
    /// Retry/reconnect/reroute/account-fallback/repair while it can still resolve: always silent.
    Transient,
}

impl Level {
    fn parse(s: &str) -> Result<Level> {
        Ok(match s {
            "top_level" => Level::TopLevel,
            "child" => Level::Child,
            "overseer_self" => Level::OverseerSelf,
            other => bail!("unknown level {other:?}"),
        })
    }
}

impl Transition {
    fn parse(s: &str) -> Result<Transition> {
        Ok(match s {
            "started" => Transition::Started,
            "completed" => Transition::Completed,
            "needs_permission" => Transition::NeedsPermission,
            "needs_reply" => Transition::NeedsReply,
            "needs_sign_in" => Transition::NeedsSignIn,
            "cannot_continue" => Transition::CannotContinue,
            "failed" => Transition::Failed,
            "stopped_unexpectedly" => Transition::StoppedUnexpectedly,
            "swarm_initiated" => Transition::SwarmInitiated,
            "swarm_complete" => Transition::SwarmComplete,
            "swarm_needs_attention" => Transition::SwarmNeedsAttention,
            "transient" => Transition::Transient,
            other => bail!("unknown transition {other:?}"),
        })
    }

    /// The canonical key for this transition on its own, or `None` for transient recovery.
    fn key(self) -> Option<&'static str> {
        Some(match self {
            Transition::Started => "agent_started",
            Transition::Completed => "agent_complete",
            Transition::NeedsPermission => "agent_permission_required",
            Transition::NeedsReply => "agent_reply_required",
            Transition::NeedsSignIn => "agent_sign_in_required",
            Transition::CannotContinue => "agent_cannot_continue",
            Transition::Failed => "agent_failed",
            Transition::StoppedUnexpectedly => "agent_stopped_unexpectedly",
            Transition::SwarmInitiated => "swarm_initiated",
            Transition::SwarmComplete => "swarm_complete",
            Transition::SwarmNeedsAttention => "swarm_needs_attention",
            Transition::Transient => return None,
        })
    }

    /// Whether this is an owner-actionable need (what the plural line coalesces).
    fn is_owner_need(self) -> bool {
        matches!(
            self,
            Transition::NeedsPermission
                | Transition::NeedsReply
                | Transition::NeedsSignIn
                | Transition::CannotContinue
        )
    }
}

/// The line for one unit's transition in isolation (before coalescing): silent for child and
/// Overseer's ordinary work and for transient recovery; otherwise the transition's key. Overseer's
/// own actionable owner needs still announce.
pub fn line(level: Level, transition: Transition) -> Option<&'static str> {
    match level {
        Level::Child => None,
        Level::OverseerSelf => {
            if transition.is_owner_need() {
                transition.key()
            } else {
                None
            }
        }
        Level::TopLevel => transition.key(),
    }
}

/// When a unit reports more than one owner need, the most specific one announces: a
/// permission/reply/sign-in need outranks a generic "cannot continue".
pub fn most_specific(a: Transition, b: Transition) -> Transition {
    let rank = |t: Transition| match t {
        Transition::NeedsPermission | Transition::NeedsReply | Transition::NeedsSignIn => 2,
        Transition::CannotContinue => 1,
        _ => 0,
    };
    if rank(b) > rank(a) {
        b
    } else {
        a
    }
}

/// When `distinct_need_units` (counting this one) distinct top-level units hold unresolved
/// owner-actionable needs within the window, the plural line replaces the individual need lines; a
/// single Swarm's needs coalesce to its own swarm line. Starts, completions and terminal outcomes
/// are never coalesced, so callers apply this only for need transitions.
pub fn coalesce_needs(distinct_need_units: usize, all_within_one_swarm: bool) -> Option<&'static str> {
    if distinct_need_units >= 2 {
        Some(if all_within_one_swarm {
            "swarm_needs_attention"
        } else {
            "agents_need_attention"
        })
    } else {
        None
    }
}

/// Read-only classification for inspection and for the eventual producer wiring to call
/// (`audio.classify`). Input `{ level?, transition | needs:[...], distinct_need_units?,
/// within_one_swarm? }`; returns the single `key` to play, or silence. Never plays.
pub fn classify(p: &Value) -> Result<Value> {
    let level = Level::parse(p["level"].as_str().unwrap_or("top_level"))?;
    let transition = match p["needs"].as_array() {
        Some(arr) if !arr.is_empty() => arr
            .iter()
            .map(|v| Transition::parse(v.as_str().unwrap_or("")))
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .reduce(most_specific)
            .unwrap(),
        _ => Transition::parse(
            p["transition"]
                .as_str()
                .ok_or_else(|| anyhow!("transition or needs is required"))?,
        )?,
    };
    let mut key = line(level, transition);
    // Several distinct needy top-level units within the window announce the plural / swarm line.
    if key.is_some() && transition.is_owner_need() {
        let distinct = p["distinct_need_units"].as_u64().unwrap_or(1) as usize;
        if let Some(plural) = coalesce_needs(distinct, p["within_one_swarm"].as_bool().unwrap_or(false)) {
            key = Some(plural);
        }
    }
    Ok(json!({ "key": key, "silent": key.is_none() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_pack::KEYS;

    #[test]
    fn every_top_level_transition_maps_to_a_canonical_key_or_silence() {
        let cases = [
            (Transition::Started, Some("agent_started")),
            (Transition::Completed, Some("agent_complete")),
            (Transition::NeedsPermission, Some("agent_permission_required")),
            (Transition::NeedsReply, Some("agent_reply_required")),
            (Transition::NeedsSignIn, Some("agent_sign_in_required")),
            (Transition::CannotContinue, Some("agent_cannot_continue")),
            (Transition::Failed, Some("agent_failed")),
            (Transition::StoppedUnexpectedly, Some("agent_stopped_unexpectedly")),
            (Transition::SwarmInitiated, Some("swarm_initiated")),
            (Transition::SwarmComplete, Some("swarm_complete")),
            (Transition::SwarmNeedsAttention, Some("swarm_needs_attention")),
            (Transition::Transient, None),
        ];
        for (t, expected) in cases {
            let got = line(Level::TopLevel, t);
            assert_eq!(got, expected, "{t:?}");
            if let Some(key) = got {
                assert!(KEYS.contains(&key), "{key} must be a canonical key");
            }
        }
    }

    #[test]
    fn child_work_is_always_silent() {
        for t in [
            Transition::Started,
            Transition::Completed,
            Transition::NeedsPermission,
            Transition::Failed,
            Transition::SwarmInitiated,
        ] {
            assert_eq!(line(Level::Child, t), None, "{t:?}");
        }
    }

    #[test]
    fn overseer_self_is_silent_except_for_its_owner_needs() {
        assert_eq!(line(Level::OverseerSelf, Transition::Started), None);
        assert_eq!(line(Level::OverseerSelf, Transition::Completed), None);
        assert_eq!(line(Level::OverseerSelf, Transition::Failed), None);
        assert_eq!(
            line(Level::OverseerSelf, Transition::NeedsPermission),
            Some("agent_permission_required")
        );
        assert_eq!(
            line(Level::OverseerSelf, Transition::NeedsReply),
            Some("agent_reply_required")
        );
    }

    #[test]
    fn transient_recovery_is_silent_at_every_level() {
        for level in [Level::TopLevel, Level::Child, Level::OverseerSelf] {
            assert_eq!(line(level, Transition::Transient), None, "{level:?}");
        }
    }

    #[test]
    fn a_specific_need_outranks_cannot_continue() {
        assert_eq!(
            most_specific(Transition::CannotContinue, Transition::NeedsPermission),
            Transition::NeedsPermission
        );
        assert_eq!(
            most_specific(Transition::NeedsSignIn, Transition::CannotContinue),
            Transition::NeedsSignIn
        );
        assert_eq!(
            most_specific(Transition::CannotContinue, Transition::CannotContinue),
            Transition::CannotContinue
        );
    }

    #[test]
    fn two_distinct_needy_units_coalesce_to_the_plural_or_swarm_line() {
        assert_eq!(coalesce_needs(0, false), None);
        assert_eq!(coalesce_needs(1, false), None);
        assert_eq!(coalesce_needs(2, false), Some("agents_need_attention"));
        assert_eq!(coalesce_needs(3, true), Some("swarm_needs_attention"));
    }

    #[test]
    fn terminal_outcomes_are_distinct_and_not_owner_needs() {
        assert_ne!(
            line(Level::TopLevel, Transition::Failed),
            line(Level::TopLevel, Transition::StoppedUnexpectedly)
        );
        assert!(!Transition::Failed.is_owner_need());
        assert!(!Transition::StoppedUnexpectedly.is_owner_need());
        // A terminal outcome is never turned into the plural attention line.
        assert_eq!(
            classify(&json!({
                "level": "top_level", "transition": "failed", "distinct_need_units": 5
            }))
            .unwrap()["key"],
            "agent_failed"
        );
    }

    #[test]
    fn classify_coalesces_a_need_when_several_units_are_needy() {
        let one = classify(&json!({ "level": "top_level", "transition": "needs_permission" })).unwrap();
        assert_eq!(one["key"], "agent_permission_required");
        let many = classify(&json!({
            "level": "top_level", "transition": "needs_permission", "distinct_need_units": 2
        }))
        .unwrap();
        assert_eq!(many["key"], "agents_need_attention");
        let swarm = classify(&json!({
            "level": "top_level", "transition": "needs_reply",
            "distinct_need_units": 2, "within_one_swarm": true
        }))
        .unwrap();
        assert_eq!(swarm["key"], "swarm_needs_attention");
    }

    #[test]
    fn classify_picks_the_most_specific_of_several_needs() {
        let got = classify(&json!({
            "level": "top_level", "needs": ["cannot_continue", "needs_sign_in"]
        }))
        .unwrap();
        assert_eq!(got["key"], "agent_sign_in_required");
    }

    #[test]
    fn classify_reports_silence_for_child_work_and_rejects_unknown_input() {
        let silent = classify(&json!({ "level": "child", "transition": "completed" })).unwrap();
        assert_eq!(silent["silent"], true);
        assert_eq!(silent["key"], Value::Null);
        assert!(classify(&json!({ "level": "top_level", "transition": "napping" })).is_err());
        assert!(classify(&json!({ "level": "top_level" })).is_err());
    }
}
