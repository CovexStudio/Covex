import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from operation_report import report, read


class OperationTests(TestCase):
    def setUp(self):
        self.commit = 'b'*40
        self.sync = dict(connected=True, stalled=False, submit_ready=True, behind_daa=0,
                         last_error='', stall_reason='', tip_daa=2, scanned_daa=2, scanned_unchanged_secs=2, chain_ready=True,
                         submit_policy='covex.chain-observation.v1', tip_unchanged_secs=2, last_ok_age_secs=1)
        self.counts = dict(observed_at=100, compile_slots=2, compile_active=1, compile_waiting=0,
                           compile_refused_total=4, compile_unavailable_total=1, relay_unknown_total=2)
        self.status = dict(status='ok', network='mainnet', node_connected=True, submit_ready=True,
                           git_commit_full=self.commit, operations=self.counts,
                           node_sync={'mainnet':self.sync})
        self.queue = dict(observed_at=100, worker_backlog=1, reconcile_required=0,
                          oldest_pending_seconds=899)
        self.disk = SimpleNamespace(total=100, free=20)

    def check(self, now=100):
        return report(self.status, self.queue, self.commit, now, self.disk)

    def test_only_allowlisted_aggregate_fields_even_on_failure(self):
        for row in (self.sync, self.status, self.queue, self.counts):
            row['error'] = 'privacy-marker'
        self.assertEqual(self.check()['alerts'], [])
        self.status['git_commit_full'] = 'privacy-marker'
        result = self.check()
        self.assertNotIn('privacy-marker', json.dumps(result))
        self.assertEqual(result['alerts'], ['RELEASE_MISMATCH'])

    def test_thresholds(self):
        self.sync['submit_ready'] = False
        self.disk.free = 19
        self.counts['compile_waiting'] = 4
        self.queue['oldest_pending_seconds'] = 900
        self.assertEqual(self.check()['alerts'], [
            'CHAIN_FRESHNESS','DISK_HEADROOM','COMPILER_QUEUE_FULL','RECONCILIATION'])
        self.sync['submit_ready'] = True
        self.assertNotIn('CHAIN_FRESHNESS', self.check()['alerts'])
        self.assertIn('CHAIN_FRESHNESS', self.check(279)['alerts'])

    def test_queue_and_scan_measurements_age_independently(self):
        self.queue['observed_at'] = 101
        self.sync.update(tip_daa=12_002, scanned_daa=10_001, behind_daa=2001, scanned_unchanged_secs=299)
        self.assertEqual(self.check(101)['alerts'], [])
        sample = self.check(102)
        self.assertEqual(sample['alerts'], ['CHAIN_FRESHNESS', 'RECONCILIATION'])
        self.assertEqual(sample['metrics']['oldest_pending_seconds'], 900)
        self.queue.update(worker_backlog=0, oldest_pending_seconds=0)
        self.sync.update(scanned_daa=10_002, behind_daa=2000)
        sample = self.check(102)
        self.assertEqual(sample['alerts'], [])
        self.assertEqual(sample['metrics']['oldest_pending_seconds'], 0)

    def test_aggregate_refusal_and_invalid_scan_override_nested_readiness(self):
        self.status['submit_ready'] = False
        self.assertEqual(self.check()['alerts'], ['CHAIN_FRESHNESS'])
        self.status['submit_ready'] = True
        for changes in (dict(chain_ready=False), dict(scanned_daa=0), dict(scanned_daa=3),
                        dict(behind_daa=1), dict(submit_policy='unrecognized'),
                        dict(last_error='unavailable'), dict(stall_reason='indexer_frozen')):
            with self.subTest(changes=changes), patch.dict(self.sync, changes):
                self.assertEqual(self.check()['alerts'], ['CHAIN_FRESHNESS'])

    def test_stale_future_and_malformed_readings_are_unverified(self):
        for now in [99, 280]:
            with self.assertRaises(ValueError):
                self.check(now)
        self.queue['worker_backlog'] = False
        with self.assertRaises(ValueError):
            self.check()
        with TemporaryDirectory() as d:
            path = Path(d)/'data.json'
            path.write_text('{"ready":true, "ready":false}')
            with self.assertRaises(ValueError):
                read(path)
