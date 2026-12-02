use anyhow::Result;
use rusqlite::Connection;

/// Swarm's tables as build 3fa8912f0 makes them, the owner's production schema (no
/// upgrades from older builds). `CREATE ... IF NOT EXISTS` leaves an existing database untouched.
pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS swarm_serial_audit_turns(
          run_id TEXT NOT NULL, owner_generation INTEGER NOT NULL,
          executor_run_id TEXT NOT NULL, process_generation INTEGER NOT NULL,
          route TEXT NOT NULL, attempt_id TEXT UNIQUE, state TEXT NOT NULL,
          completion TEXT, report TEXT, reason TEXT,
          created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL,
          last_polled_ms INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(executor_run_id,process_generation)
        );
        CREATE TABLE IF NOT EXISTS swarm_runs(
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
        CREATE TABLE IF NOT EXISTS swarm_start_confirmations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          readback_sha256 TEXT NOT NULL,
          readback TEXT NOT NULL,
          confirmed_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_native_batches(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          generation INTEGER NOT NULL,
          turn_id TEXT NOT NULL,
          turn_token TEXT NOT NULL,
          claimed_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_create_requests(
          request_scope TEXT NOT NULL,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(request_scope,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_revision_requests(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_requirement_changes(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          applied_revision INTEGER,
          applied_ms INTEGER,
          PRIMARY KEY(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_stop_requests(
          request_scope TEXT NOT NULL,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(request_scope,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_limit_events(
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
        CREATE TABLE IF NOT EXISTS swarm_deadline_extensions(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          expected_deadline_at_ms INTEGER NOT NULL,
          additional_ms INTEGER NOT NULL,
          old_deadline_at_ms INTEGER NOT NULL,
          new_deadline_at_ms INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_target_changes(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_estimate_revocations(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_availability(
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
        CREATE TABLE IF NOT EXISTS swarm_benefit_decisions(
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
        CREATE TABLE IF NOT EXISTS swarm_benefit_attempt_outcomes(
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
        CREATE INDEX IF NOT EXISTS swarm_benefit_outcomes_run
          ON swarm_benefit_attempt_outcomes(run_id,revision,wave);
        CREATE TABLE IF NOT EXISTS swarm_jobs(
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
        CREATE INDEX IF NOT EXISTS swarm_jobs_page ON swarm_jobs(run_id,id);
        CREATE INDEX IF NOT EXISTS swarm_jobs_status_page ON swarm_jobs(run_id,status,id);
        CREATE TABLE IF NOT EXISTS swarm_attempts(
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
        CREATE INDEX IF NOT EXISTS swarm_attempts_job ON swarm_attempts(run_id,job_id);
        CREATE TABLE IF NOT EXISTS swarm_messages(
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
        CREATE INDEX IF NOT EXISTS swarm_inbox ON swarm_messages(run_id,recipient,seq);
        CREATE TABLE IF NOT EXISTS swarm_operation_order(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          kind TEXT NOT NULL CHECK(kind IN ('result','accept','revoke','stop')),
          created_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS swarm_operation_run ON swarm_operation_order(run_id,seq);
        CREATE TABLE IF NOT EXISTS swarm_claims(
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
        CREATE INDEX IF NOT EXISTS swarm_claims_active ON swarm_claims(resource,status);
        CREATE TABLE IF NOT EXISTS swarm_resource_observations(
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          resource TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('read','write')),
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(attempt_id,resource)
        );
        CREATE INDEX IF NOT EXISTS swarm_observations_resource
          ON swarm_resource_observations(resource);
        CREATE TABLE IF NOT EXISTS swarm_resource_contamination(
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL REFERENCES swarm_attempts(id),
          resource TEXT NOT NULL,
          peer_run_id TEXT NOT NULL,
          peer_job_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,job_id,attempt_id,resource,peer_run_id,peer_job_id)
        );
        CREATE INDEX IF NOT EXISTS swarm_contamination_attempt
          ON swarm_resource_contamination(run_id,job_id,attempt_id);
        CREATE TABLE IF NOT EXISTS swarm_artifacts(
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
        CREATE TABLE IF NOT EXISTS swarm_integrations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          repo_root TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          branch TEXT NOT NULL,
          current_commit TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          updated_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_integrated_artifacts(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          artifact_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          commit_sha TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
        CREATE TABLE IF NOT EXISTS swarm_verifications(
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
          finished_ms INTEGER,
          native_spec TEXT,
          native_supervisor TEXT,
          native_phase TEXT,
          native_receipt TEXT,
          UNIQUE(run_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_integration_intents(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          artifact_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          prior_commit TEXT NOT NULL,
          expected_tree TEXT NOT NULL,
          artifact_sha256 TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_artifact_revocations(
          run_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id,target_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
        CREATE TABLE IF NOT EXISTS swarm_artifact_grants(
          run_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,artifact_id,target_id),
          FOREIGN KEY(run_id,artifact_id) REFERENCES swarm_artifacts(run_id,id)
        );
        CREATE TABLE IF NOT EXISTS swarm_decisions(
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
        CREATE TABLE IF NOT EXISTS swarm_conflicts(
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
        CREATE INDEX IF NOT EXISTS swarm_conflicts_by_status
          ON swarm_conflicts(run_id,status);
        CREATE TABLE IF NOT EXISTS swarm_completions(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          request_sha256 TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          summary TEXT NOT NULL,
          verification TEXT NOT NULL,
          checks TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_partial_reports(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          request_sha256 TEXT NOT NULL,
          generation INTEGER NOT NULL,
          revision INTEGER NOT NULL,
          reason TEXT NOT NULL CHECK(length(reason)>0 AND length(reason)<=128),
          summary TEXT NOT NULL,
          limitations TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_completion_invalidations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_completions(run_id),
          reason TEXT NOT NULL,
          resource TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_director_turns(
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
        CREATE TABLE IF NOT EXISTS swarm_audit_checks(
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
        CREATE TABLE IF NOT EXISTS swarm_director_owners(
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
        CREATE UNIQUE INDEX IF NOT EXISTS swarm_one_director_turn
          ON swarm_director_turns(run_id) WHERE status='active';
        CREATE TABLE IF NOT EXISTS swarm_director_turn_messages(
          turn_id TEXT NOT NULL REFERENCES swarm_director_turns(id),
          seq INTEGER NOT NULL REFERENCES swarm_messages(seq),
          PRIMARY KEY(turn_id,seq)
        );
        CREATE TABLE IF NOT EXISTS swarm_policy_settings(
          scope TEXT NOT NULL CHECK(scope IN ('application','category')),
          scope_key TEXT NOT NULL,
          policy TEXT NOT NULL,
          allowed_targets TEXT NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(scope,scope_key)
        );
        CREATE TABLE IF NOT EXISTS swarm_allocations(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          pool_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          allocation_milli INTEGER NOT NULL,
          reserve_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,pool_id,window_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_pool_caps(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          pool_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          allocation_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,pool_id,window_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_admissions(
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
        CREATE INDEX IF NOT EXISTS swarm_admissions_attempt ON swarm_admissions(attempt_id);
        CREATE TABLE IF NOT EXISTS swarm_admission_observations(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL,
          target_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('blocked','admitted')),
          reason TEXT,
          observed_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_reservations(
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
        CREATE INDEX IF NOT EXISTS swarm_reservations_pool ON swarm_reservations(pool_id,window_id,status);
        CREATE TABLE IF NOT EXISTS swarm_growth(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          wave_start_ms INTEGER NOT NULL,
          admitted_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_scheduler_cursor(
          id INTEGER PRIMARY KEY CHECK(id=1),
          last_category_key TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_scheduler_admissions(
          request_id TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          job_id TEXT NOT NULL,
          attempt_id TEXT NOT NULL UNIQUE REFERENCES swarm_attempts(id),
          target_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_dispatch_intents(
          request_id TEXT PRIMARY KEY,
          request_sha256 TEXT NOT NULL,
          request_json TEXT NOT NULL,
          failure_injected INTEGER NOT NULL DEFAULT 0 CHECK(failure_injected IN (0,1)),
          created_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_review_gate(
          run_id TEXT PRIMARY KEY REFERENCES swarm_runs(id),
          held INTEGER NOT NULL CHECK(held IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS swarm_worker_launches(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          job_id TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          overseer_run_id TEXT UNIQUE REFERENCES runs(id),
          created_ms INTEGER NOT NULL,
          launch_phase TEXT CHECK(launch_phase IN ('reserved','linked','spawn_requested')),
          source_binding TEXT
        );
        CREATE TABLE IF NOT EXISTS swarm_stop_signals(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id),
          overseer_run_id TEXT NOT NULL REFERENCES runs(id),
          attempts INTEGER NOT NULL,
          last_attempt_ms INTEGER NOT NULL,
          last_outcome TEXT NOT NULL CHECK(last_outcome IN ('requested','unconfirmed')),
          PRIMARY KEY(run_id,overseer_run_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_worker_liveness(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          state TEXT NOT NULL CHECK(state IN ('reachable','suspect','unknown')),
          unreachable_since_ms INTEGER,
          last_sample_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS swarm_effects(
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
        CREATE INDEX IF NOT EXISTS swarm_effects_job ON swarm_effects(run_id,job_id,outcome);
        CREATE UNIQUE INDEX IF NOT EXISTS swarm_effects_operation
          ON swarm_effects(run_id,operation_sha256);
        CREATE TABLE IF NOT EXISTS swarm_findings(
          run_id TEXT NOT NULL REFERENCES swarm_runs(id) ON DELETE CASCADE,
          finding_id TEXT NOT NULL,
          title TEXT NOT NULL,
          root_cause TEXT,
          merged_into TEXT,
          created_revision INTEGER NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_finding_evidence(
          run_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id,job_id,artifact_id,endpoint),
          FOREIGN KEY(run_id,finding_id) REFERENCES swarm_findings(run_id,finding_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_finding_entries(
          run_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          endpoint TEXT NOT NULL,
          entry TEXT NOT NULL,
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,finding_id,endpoint)
        );
        CREATE TABLE IF NOT EXISTS swarm_reproductions(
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
        CREATE TABLE IF NOT EXISTS swarm_reproduction_sources(
          run_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          finding_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          PRIMARY KEY(run_id,message_id)
        );
        CREATE TABLE IF NOT EXISTS swarm_session_reuse(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL,
          from_attempt TEXT NOT NULL REFERENCES swarm_attempts(id),
          native_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS swarm_session_reuse_once ON swarm_session_reuse(from_attempt);
        CREATE TABLE IF NOT EXISTS swarm_reproduction_charges(
          attempt_id TEXT PRIMARY KEY REFERENCES swarm_attempts(id),
          run_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          unit TEXT NOT NULL,
          amount_milli INTEGER NOT NULL,
          created_ms INTEGER NOT NULL
        );
        "#,
    )?;
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS swarm_active_category
          ON swarm_runs(category_key)
          WHERE status IN ('planning','running','paused','stalled','draining','stopping');")?;
    Ok(())
}

