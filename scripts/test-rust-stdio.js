'use strict';
// These exact real-subprocess cases fail with Nextest's inner capture on macOS,
// but pass from the same binaries with inherited stdio, including outer pipes.
// Keep their assertions/deadlines and all other tests' parallel capture unchanged.
const cases = Object.freeze([
  'mods::references::tests::confirmed_program_reinstall_has_new_turn_authority_and_never_revives_old_capture',
  'mods::references::tests::confirmed_reference_requires_actual_open_turn_and_captured_enabled_binding',
  'mods::references::tests::confirmed_remove_defers_exact_held_bytes_and_refuses_new_acquisition',
  'swarm::native::tests::director_help_probe_drains_large_output_while_process_runs',
  'swarm::native::tests::director_help_probe_keeps_flags_beside_non_utf8_noise',
]);
const filter = 'package(overseerd) & binary(=overseerd) & (' + cases.map(name => 'test(=' + name + ')').join(' | ') + ')';
const stage = 'Rust (isolated subprocess stdio checks)';
module.exports = { cases, filter, stage };
