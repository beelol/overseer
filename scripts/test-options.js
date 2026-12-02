'use strict';
// Candidate release defaults, including the unqualified Rust12/UI4 capacity experiment.
// Qualification still belongs to the complete release command.
function positive(value, label) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`${label} requires a positive integer`);
  }
  return Number(value);
}
function parse(args, environment = {}, cap = 8, rustDefault = Math.min(12, require('node:os').availableParallelism())) {
  const value = name => {
    const matches = args.filter(arg => arg === name || arg.startsWith(`${name}=`));
    if (matches.length > 1) throw new Error(`${name} may only be supplied once`);
    return matches.length ? positive(matches[0].slice(name.length + 1), name) : undefined;
  };
  const suppliedJobs = value('--jobs'), suppliedRust = value('--rust-jobs');
  const serial = args.includes('--serial');
  if (args.includes('--overlap') && args.includes('--no-overlap')) throw new Error('--overlap conflicts with --no-overlap');
  if (serial && (suppliedRust !== undefined || suppliedJobs > 1 || args.includes('--overlap'))) {
    throw new Error('--serial uses Cargo, one UI worker and no overlap; remove conflicting worker or overlap options');
  }
  const fixtureWorkers = positive(environment.OVERSEER_TEST_OVERLAP_DAEMON_WORKERS ?? '2', 'OVERSEER_TEST_OVERLAP_DAEMON_WORKERS');
  // Let waiting Rust fixtures overlap without multiplying each daemon's Tokio
  // workers. The native UI keeps its measured two-thread runtime. An explicit
  // legacy shared override still applies to both unless Rust overrides it.
  const rustFixtureWorkers = positive(environment.OVERSEER_TEST_RUST_DAEMON_WORKERS ?? environment.OVERSEER_TEST_OVERLAP_DAEMON_WORKERS ?? '1', 'OVERSEER_TEST_RUST_DAEMON_WORKERS');
  const requestedJobs = serial ? 1 : suppliedJobs ?? 4;
  const jobs = Math.min(8, positive(cap, 'UI machine cap'), requestedJobs);
  return { serial, requestedJobs, jobs, rustJobs: serial ? undefined : suppliedRust ?? positive(rustDefault, 'Rust default capacity'),
    overlap: !serial && !args.includes('--no-overlap') && !args.includes('--no-ui') && jobs > 1,
    fixtureWorkers: String(fixtureWorkers), rustFixtureWorkers: String(rustFixtureWorkers) };
}
function fixtureEnvironment(workers) {
  return { OVERSEER_TEST_DAEMON_WORKERS: workers, TOKIO_WORKER_THREADS: workers };
}
module.exports = { parse, fixtureEnvironment };
