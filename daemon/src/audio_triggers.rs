//! Producer-side semantic derivation for the twelve-line classifier (AC-275–286).
//!
//! [`crate::audio_classify`] decides which canonical line a *semantic* transition announces. But a
//! raw daemon event is not yet a semantic transition: the trigger audit
//! (`docs/audits/2026-10-03-audio-twelve-trigger-inventory.md`) calls out three dispositions a
//! producer must supply before the classifier can be trusted, and which the legacy broad-key loop
//! never computed:
//!
//! - **recovery-exhausted** — whether permitted automatic recovery (retry, reconnect, reroute,
//!   account fallback, token refresh, reattach) is still running or has been exhausted. A blocked,
//!   failed, sign-in or lost state announces only once recovery is exhausted; while it can still
//!   resolve it is [`Recovery::Recovering`] and stays silent.
//! - **need-identity** — a stable *logical* identity for an owner-actionable need, so a producer
//!   deduplicates by the need itself (and re-announces a genuinely new need after the old one
//!   clears) rather than by run id or by identical sound within a time window.
//! - **swarm-membership** — where a unit sits relative to a Swarm and the agent hierarchy, so a
//!   director/worker's constituent starts, completions and needs are suppressed in favour of the
//!   whole-Swarm lines, exactly as the standard requires.
//!
//! This module is pure: the daemon reads the store to fill a [`Signal`], and this turns it into one
//! [`Decision`]. Resolving a key to a file ([`crate::audio_pack`]), cross-unit coalescing and
//! pre-playback freshness stay with the caller (`audio.rs`), which has the live state they need.

use crate::audio_classify::{line, Level, Transition};

/// Whether permitted automatic recovery for a blocked/failed/auth/lost state is still running
/// (silent) or has been exhausted (eligible to announce). Starts, completions and live owner
/// questions carry [`Recovery::Exhausted`]: they are not recovery states.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recovery {
    Recovering,
    Exhausted,
}

/// Where a unit sits relative to a Swarm and the agent tree — the swarm-membership disposition,
/// taken from [`crate::daemon::Daemon::run_role`]. Only [`Role::Agent`] (a root) and
/// [`Role::SwarmDirector`] (for the whole-Swarm lines) ever announce; everything else is a
/// constituent or Overseer's own machinery.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// A top-level agent (no parent) that is not part of a Swarm.
    Agent,
    /// A child/worker of another agent. Always silent on its own.
    Child,
    /// Overseer's own run. Silent except for its actionable owner needs.
    Overseer,
    /// A watcher/check-in run. Always silent.
    Watcher,
    /// A Swarm director: the only unit allowed to speak the whole-Swarm lines.
    SwarmDirector,
    /// A Swarm worker. Silent; its needs coalesce into the director's Swarm line.
    SwarmWorker,
}

/// The semantic state of one logical unit after the producer has derived it from raw events. This
/// is the vocabulary the classifier understands, distinct from the transport-level event kinds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// A top-level agent actually begins its first work turn.
    Started,
    /// A top-level logical task reaches successful completion.
    Completed,
    /// A live owner-actionable permission decision remains.
    Permission,
    /// A live agent question or required information needs an owner answer.
    Reply,
    /// Authentication is required and no permitted signed-in route can continue.
    SignIn,
    /// Work is blocked with an actionable owner decision, with no more specific need.
    Blocked,
    /// The logical task ends unsuccessfully.
    Failed,
    /// An active top-level agent loses its execution unexpectedly.
    StoppedUnexpectedly,
    /// An accepted Swarm director is running and ready to dispatch.
    SwarmInitiated,
    /// The whole Swarm objective has passed its completion and verification conditions.
    SwarmComplete,
    /// The whole Swarm is blocked on a real owner action.
    SwarmNeedsAttention,
}

impl State {
    /// The classifier transition this state maps to for a top-level agent.
    fn agent_transition(self) -> Option<Transition> {
        Some(match self {
            State::Started => Transition::Started,
            State::Completed => Transition::Completed,
            State::Permission => Transition::NeedsPermission,
            State::Reply => Transition::NeedsReply,
            State::SignIn => Transition::NeedsSignIn,
            State::Blocked => Transition::CannotContinue,
            State::Failed => Transition::Failed,
            State::StoppedUnexpectedly => Transition::StoppedUnexpectedly,
            // Swarm transitions never belong to a plain agent.
            State::SwarmInitiated | State::SwarmComplete | State::SwarmNeedsAttention => {
                return None
            }
        })
    }

    /// The whole-Swarm transition for a director; the constituent agent states are suppressed.
    fn swarm_transition(self) -> Option<Transition> {
        Some(match self {
            State::SwarmInitiated => Transition::SwarmInitiated,
            State::SwarmComplete => Transition::SwarmComplete,
            State::SwarmNeedsAttention => Transition::SwarmNeedsAttention,
            _ => return None,
        })
    }

    /// Whether this state is one that only announces once automatic recovery is exhausted. A live
    /// permission or reply need is not a recovery state: it announces immediately.
    fn gated_by_recovery(self) -> bool {
        matches!(
            self,
            State::SignIn
                | State::Blocked
                | State::Failed
                | State::StoppedUnexpectedly
                | State::SwarmNeedsAttention
        )
    }

    /// Whether this state is an owner-actionable need (what the plural/Swarm line coalesces and
    /// what the caller deduplicates by need identity).
    pub fn is_owner_need(self) -> bool {
        matches!(
            self,
            State::Permission
                | State::Reply
                | State::SignIn
                | State::Blocked
                | State::SwarmNeedsAttention
        )
    }
}

/// One unit's semantic signal, assembled by the daemon from a live event plus the three
/// dispositions. `identity` is the logical need identity used for deduplication; it is only
/// meaningful for owner-need states.
#[derive(Clone, Debug)]
pub struct Signal {
    pub role: Role,
    pub is_root: bool,
    pub state: State,
    pub recovery: Recovery,
    pub identity: Option<String>,
}

/// The single decision for one unit before cross-unit coalescing: the canonical key to announce
/// (or `None` for silence), whether it is an owner need, whether it belongs to a Swarm, and the
/// logical need identity the caller deduplicates by.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decision {
    pub key: Option<&'static str>,
    pub is_owner_need: bool,
    pub within_swarm: bool,
    pub need_identity: Option<String>,
}

impl Decision {
    fn silent() -> Self {
        Decision {
            key: None,
            is_owner_need: false,
            within_swarm: false,
            need_identity: None,
        }
    }
}

/// Derive the one canonical decision for a unit's signal. Silent whenever recovery can still
/// resolve a gated state, whenever a constituent (child/worker) or Overseer's ordinary work
/// reports, and whenever a plain agent reports a Swarm-only state (or vice versa).
pub fn derive(signal: &Signal) -> Decision {
    // Retry/reconnect/reroute/account-fallback/refresh/reattach while it can still resolve: silent
    // at every level, for every state that is gated by recovery.
    if signal.recovery == Recovery::Recovering && signal.state.gated_by_recovery() {
        return Decision::silent();
    }

    match signal.role {
        // Watchers and any non-root constituent agent are the daemon's business, never the owner's.
        Role::Watcher | Role::Child | Role::SwarmWorker => Decision::silent(),
        Role::Agent => {
            if !signal.is_root {
                return Decision::silent();
            }
            let Some(transition) = signal.state.agent_transition() else {
                return Decision::silent();
            };
            Decision {
                key: line(Level::TopLevel, transition),
                is_owner_need: signal.state.is_owner_need(),
                within_swarm: false,
                need_identity: signal.identity.clone().filter(|_| signal.state.is_owner_need()),
            }
        }
        Role::Overseer => {
            // Overseer's own starts/completions stay silent; only its actionable owner needs speak.
            let Some(transition) = signal.state.agent_transition() else {
                return Decision::silent();
            };
            Decision {
                key: line(Level::OverseerSelf, transition),
                is_owner_need: signal.state.is_owner_need(),
                within_swarm: false,
                need_identity: signal.identity.clone().filter(|_| signal.state.is_owner_need()),
            }
        }
        Role::SwarmDirector => {
            // A director speaks only the whole-Swarm lines; its own agent-level starts, completions
            // and individual needs are suppressed in favour of the Swarm aggregate.
            let Some(transition) = signal.state.swarm_transition() else {
                return Decision::silent();
            };
            Decision {
                key: line(Level::TopLevel, transition),
                is_owner_need: signal.state.is_owner_need(),
                within_swarm: true,
                need_identity: signal.identity.clone().filter(|_| signal.state.is_owner_need()),
            }
        }
    }
}

/// Map a [`crate::daemon::Daemon::run_role`] string to a [`Role`]. An unknown role is treated as a
/// child (silent): a role the daemon cannot vouch for never announces.
pub fn role_from_run_role(role: &str) -> Role {
    match role {
        "agent" => Role::Agent,
        "overseer" => Role::Overseer,
        "watcher" => Role::Watcher,
        "swarm_director" => Role::SwarmDirector,
        "swarm_worker" => Role::SwarmWorker,
        _ => Role::Child,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_pack::KEYS;

    fn signal(role: Role, state: State, recovery: Recovery) -> Signal {
        Signal {
            role,
            is_root: true,
            state,
            recovery,
            identity: None,
        }
    }

    #[test]
    fn a_top_level_agent_maps_each_state_to_its_canonical_key() {
        let cases = [
            (State::Started, "agent_started"),
            (State::Completed, "agent_complete"),
            (State::Permission, "agent_permission_required"),
            (State::Reply, "agent_reply_required"),
            (State::SignIn, "agent_sign_in_required"),
            (State::Blocked, "agent_cannot_continue"),
            (State::Failed, "agent_failed"),
            (State::StoppedUnexpectedly, "agent_stopped_unexpectedly"),
        ];
        for (state, key) in cases {
            let got = derive(&signal(Role::Agent, state, Recovery::Exhausted));
            assert_eq!(got.key, Some(key), "{state:?}");
            assert!(KEYS.contains(&key), "{key} is canonical");
        }
    }

    #[test]
    fn recovery_still_running_is_silent_but_a_live_need_still_announces() {
        // The four recovery-gated states are silent while recovery can still resolve them.
        for state in [
            State::SignIn,
            State::Blocked,
            State::Failed,
            State::StoppedUnexpectedly,
        ] {
            assert_eq!(
                derive(&signal(Role::Agent, state, Recovery::Recovering)).key,
                None,
                "{state:?} is silent while recovering"
            );
            assert!(
                derive(&signal(Role::Agent, state, Recovery::Exhausted)).key.is_some(),
                "{state:?} announces once recovery is exhausted"
            );
        }
        // A live permission or reply need is not a recovery state: it announces regardless.
        assert_eq!(
            derive(&signal(Role::Agent, State::Permission, Recovery::Recovering)).key,
            Some("agent_permission_required")
        );
        assert_eq!(
            derive(&signal(Role::Agent, State::Reply, Recovery::Recovering)).key,
            Some("agent_reply_required")
        );
    }

    #[test]
    fn children_workers_and_watchers_never_announce() {
        for role in [Role::Child, Role::SwarmWorker, Role::Watcher] {
            for state in [State::Started, State::Completed, State::Permission, State::Failed] {
                assert_eq!(
                    derive(&signal(role, state, Recovery::Exhausted)).key,
                    None,
                    "{role:?}/{state:?}"
                );
            }
        }
    }

    #[test]
    fn a_non_root_agent_is_silent() {
        let mut s = signal(Role::Agent, State::Started, Recovery::Exhausted);
        s.is_root = false;
        assert_eq!(derive(&s).key, None);
    }

    #[test]
    fn overseer_speaks_only_its_own_owner_needs() {
        assert_eq!(derive(&signal(Role::Overseer, State::Started, Recovery::Exhausted)).key, None);
        assert_eq!(derive(&signal(Role::Overseer, State::Completed, Recovery::Exhausted)).key, None);
        assert_eq!(derive(&signal(Role::Overseer, State::Failed, Recovery::Exhausted)).key, None);
        assert_eq!(
            derive(&signal(Role::Overseer, State::Reply, Recovery::Exhausted)).key,
            Some("agent_reply_required")
        );
    }

    #[test]
    fn a_director_speaks_swarm_lines_and_suppresses_its_constituent_transitions() {
        // Constituent agent-level transitions on the director are suppressed.
        for state in [State::Started, State::Completed, State::Permission, State::Failed] {
            assert_eq!(
                derive(&signal(Role::SwarmDirector, state, Recovery::Exhausted)).key,
                None,
                "{state:?} on a director is a constituent transition"
            );
        }
        let initiated = derive(&signal(Role::SwarmDirector, State::SwarmInitiated, Recovery::Exhausted));
        assert_eq!(initiated.key, Some("swarm_initiated"));
        assert_eq!(
            derive(&signal(Role::SwarmDirector, State::SwarmComplete, Recovery::Exhausted)).key,
            Some("swarm_complete")
        );
        let need = derive(&signal(Role::SwarmDirector, State::SwarmNeedsAttention, Recovery::Exhausted));
        assert_eq!(need.key, Some("swarm_needs_attention"));
        assert!(need.within_swarm && need.is_owner_need);
    }

    #[test]
    fn a_plain_agent_never_speaks_a_swarm_line() {
        for state in [State::SwarmInitiated, State::SwarmComplete, State::SwarmNeedsAttention] {
            assert_eq!(
                derive(&signal(Role::Agent, state, Recovery::Exhausted)).key,
                None,
                "{state:?} is not a plain-agent transition"
            );
        }
    }

    #[test]
    fn owner_needs_carry_their_logical_identity_for_dedup() {
        let mut s = signal(Role::Agent, State::Permission, Recovery::Exhausted);
        s.identity = Some("req-7".into());
        let got = derive(&s);
        assert!(got.is_owner_need);
        assert_eq!(got.need_identity.as_deref(), Some("req-7"));

        // A non-need transition never carries a need identity, even if one is supplied.
        let mut started = signal(Role::Agent, State::Started, Recovery::Exhausted);
        started.identity = Some("req-7".into());
        let got = derive(&started);
        assert!(!got.is_owner_need);
        assert_eq!(got.need_identity, None);
    }

    #[test]
    fn run_role_strings_map_to_roles_and_unknown_is_a_silent_child() {
        assert_eq!(role_from_run_role("agent"), Role::Agent);
        assert_eq!(role_from_run_role("overseer"), Role::Overseer);
        assert_eq!(role_from_run_role("watcher"), Role::Watcher);
        assert_eq!(role_from_run_role("swarm_director"), Role::SwarmDirector);
        assert_eq!(role_from_run_role("swarm_worker"), Role::SwarmWorker);
        assert_eq!(role_from_run_role("something_new"), Role::Child);
    }
}
