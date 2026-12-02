"""Actual cleanup helper regression. No subprocess, advertiser or signal executes."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('mdns_proof', Path(__file__).with_name('dev-mdns-isolation.py'))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class Cleanup(unittest.TestCase):
    def test_exit_between_identity_and_signal_is_benign_only_after_negative_recheck(self):
        observations = iter([True, False, False])
        with patch.object(proof.os, 'kill', side_effect=ProcessLookupError) as kill:
            result = proof.cleanup_owned([], {123: {'pid': 123}}, lambda _: None, lambda _: next(observations))
        self.assertEqual(kill.call_count, 1)
        self.assertEqual(result, {'remainingOwnedPids': [], 'unverifiedOwnedPids': [], 'errors': []})

    def test_unknown_identity_never_signals_and_other_advertisers_still_get_checked(self):
        checked = []
        def matches(value):
            checked.append(value['pid'])
            if value['pid'] == 123:
                raise subprocess.TimeoutExpired('fixture-ps', 2)
            return False
        with patch.object(proof.os, 'kill') as kill:
            result = proof.cleanup_owned([], {123: {'pid': 123}, 456: {'pid': 456}}, lambda _: None, matches)
        kill.assert_not_called()
        self.assertIn(456, checked)
        self.assertEqual(result['unverifiedOwnedPids'], [123])
        self.assertTrue(result['errors'])

    def test_signal_race_with_unknown_recheck_is_retained_and_never_escalated(self):
        observations = iter([True, subprocess.TimeoutExpired('fixture-ps', 2), False])
        def matches(_):
            value = next(observations)
            if isinstance(value, Exception):
                raise value
            return value
        with patch.object(proof.os, 'kill', side_effect=ProcessLookupError) as kill:
            result = proof.cleanup_owned([], {123: {'pid': 123}}, lambda _: None, matches)
        self.assertEqual(kill.call_count, 1)
        self.assertEqual(result['unverifiedOwnedPids'], [123])
        self.assertTrue(result['errors'])

    def test_unknown_after_term_does_not_escalate_even_if_final_recheck_matches(self):
        observations = iter([True, subprocess.TimeoutExpired('fixture-ps', 2), True])
        def matches(_):
            value = next(observations)
            if isinstance(value, Exception):
                raise value
            return value
        with patch.object(proof.os, 'kill') as kill:
            result = proof.cleanup_owned([], {123: {'pid': 123}}, lambda _: None, matches)
        self.assertEqual(kill.call_count, 1)
        self.assertEqual(kill.call_args.args[1], proof.signal.SIGTERM)
        self.assertEqual(result['remainingOwnedPids'], [123])
        self.assertEqual(result['unverifiedOwnedPids'], [123])

    def test_unexpected_cleanup_failure_still_writes_result(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            report = {'checks': {}}
            with patch.object(proof, 'cleanup_owned', side_effect=RuntimeError('fixture')):
                proof.finalize_report(out, out / 'root', report, [], {123: {'pid': 123}}, None, None, [])
            saved = json.loads((out / 'result.json').read_text())
            self.assertEqual(saved['cleanup']['unverifiedOwnedPids'], [123])
            self.assertEqual(saved['cleanup']['errors'][0]['error'], 'RuntimeError')


if __name__ == '__main__':
    unittest.main()
