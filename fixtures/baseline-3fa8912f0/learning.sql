PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
INSERT INTO meta VALUES('auto_learning_samples_inserted','1');
CREATE TABLE auto_measurements(
              event_seq INTEGER PRIMARY KEY, observed_ms INTEGER NOT NULL, task_id TEXT NOT NULL,
              run_id TEXT NOT NULL, harness TEXT NOT NULL, profile_id TEXT, model TEXT, effort TEXT,
              input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
              reasoning_output_tokens INTEGER, cost_usd REAL);
INSERT INTO auto_measurements VALUES(14,1795928880453,'t-7be4928bc24a','r-20105b54c568','claude','system-claude',NULL,NULL,1,1,NULL,NULL,NULL);
CREATE TABLE auto_daily_aggregates(
              day_ms INTEGER NOT NULL, harness TEXT NOT NULL, profile_id TEXT NOT NULL,
              model TEXT NOT NULL, effort TEXT NOT NULL, last_observed_ms INTEGER NOT NULL, samples INTEGER NOT NULL,
              input_observations INTEGER NOT NULL, input_tokens INTEGER NOT NULL,
              output_observations INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
              cached_input_observations INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL,
              reasoning_output_observations INTEGER NOT NULL, reasoning_output_tokens INTEGER NOT NULL,
              cost_observations INTEGER NOT NULL, cost_usd REAL NOT NULL,
              PRIMARY KEY(day_ms,harness,profile_id,model,effort));
INSERT INTO auto_daily_aggregates VALUES(1795910400000,'claude','system-claude','','',1795928880453,1,1,1,1,1,0,0,0,0,0,0.0);
CREATE TABLE auto_thread_usage_observations(
              id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL,
              profile_id TEXT NOT NULL, read_account_generation INTEGER NOT NULL,
              attribution TEXT NOT NULL, observed_ms INTEGER NOT NULL,
              source TEXT NOT NULL, estimate TEXT NOT NULL);
CREATE TABLE auto_work_observations(
              work_unit_id TEXT PRIMARY KEY, run_id TEXT NOT NULL,
              profile_id TEXT, observed_ms INTEGER NOT NULL, record TEXT NOT NULL);
CREATE TABLE auto_allowance_estimates(
              profile_id TEXT NOT NULL, account_generation INTEGER NOT NULL,
              scope_key TEXT NOT NULL, observed_ms INTEGER NOT NULL, estimate TEXT NOT NULL,
              PRIMARY KEY(profile_id,account_generation,scope_key));
CREATE INDEX auto_measurements_observed ON auto_measurements(observed_ms);
CREATE INDEX auto_daily_last_observed ON auto_daily_aggregates(last_observed_ms);
CREATE INDEX auto_thread_usage_observed ON auto_thread_usage_observations(observed_ms);
CREATE INDEX auto_work_observations_recent
              ON auto_work_observations(observed_ms,work_unit_id);
CREATE INDEX auto_allowance_estimates_recent
              ON auto_allowance_estimates(observed_ms,profile_id);
CREATE INDEX auto_measurements_run_observed
              ON auto_measurements(run_id,observed_ms);
COMMIT;
