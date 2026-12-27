"""Temporary observation bytes only. No live reports, approvals or service calls."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import check_running_release as running
from release_set import checksum, read
import rollout_observations as rollout
from test_release_rehearsal import Replica
import test_running_release as fixtures


class ObservationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.private = self.root/'operator'
        self.private.mkdir(mode=0o700)
        self.evidence = self.root/'evidence'
        self.evidence.mkdir()
        f = fixtures.RunningReleaseTests()
        f.setUp()
        self.addCleanup(f.doCleanups)
        with patch.object(running, 'service', return_value=(123, f.exe)), \
                patch.object(running, 'status', return_value=f.status):
            self.active = running.observe(f.release, f.pair, f.site, f.wallet)
        self.inventory = self.root/'inventory.json'
        self.inventory.write_text(json.dumps(f.release))
        self.digest = checksum(self.inventory)
        self.manifest = self.root/'manifest.json'
        self.manifest.write_text('{"synthetic":true}')
        self.candidate = checksum(self.manifest)
        self.ledger = self.root/'ledger.json'
        self.reset_rows()
        self.generation = 'initial'
        self.generation = self.call('begin').strip()

    def reset_rows(self):
        self.outcomes = {}
        self.rows = {key: dict(status='OPEN', candidate='', proof='', sha256='')
                     for key in ('LIVE1', 'LIVE2')}
        self.save()

    def save(self):
        self.ledger.write_text(json.dumps(dict(candidate=self.candidate, records=self.rows)))

    def read_fixture(self, path):
        # Never put a passing row on disk. Only the test process sees outcomes.
        data = read(path)
        if path == self.ledger:
            for key, status in self.outcomes.items():
                data['records'][key]['status'] = status
        return data

    def call(self, action, *, generation=None, refuse=False):
        argv = ['rollout_observations.py', '--state-dir', str(self.private),
                '--generation', generation or self.generation, '--digest', self.digest,
                '--candidate', self.candidate, action]
        if action != 'begin':
            argv += ['--ledger', str(self.ledger), '--inventory', str(self.inventory)]
        output = io.StringIO()
        source = io.BytesIO(json.dumps(self.active).encode())
        with io.TextIOWrapper(source) as stream, patch.object(sys, 'stdin', stream), \
                patch.object(sys, 'argv', argv), redirect_stdout(output), \
                patch.object(rollout, 'read', self.read_fixture):
            if refuse:
                with self.assertRaises((OSError, KeyError, ValueError)):
                    rollout.main()
                self.assertFalse(output.getvalue())
            else:
                rollout.main()
        return output.getvalue()

    def attach(self, key, text):
        path = self.evidence/(key+'.txt')
        path.write_text(text)
        self.rows[key] = dict(status='RUNNING', candidate=self.candidate,
                              proof='evidence/'+path.name, sha256=checksum(path))
        self.save()
        return path

    def collect(self):
        first = self.attach('LIVE1', self.call('open1')+'synthetic sample one')
        sha = self.call('seal1').strip()
        self.assertEqual(sha, checksum(first))
        self.outcomes['LIVE1'] = 'PASS'
        second = self.call('open2')
        self.assertIn('Previous '+sha+'\n', second)
        self.attach('LIVE2', second+'synthetic sample two')
        self.call('seal2')
        self.outcomes['LIVE2'] = 'PASS'
        self.call('check')

    def test_sealing_running_bytes_never_confers_a_passing_outcome(self):
        self.attach('LIVE1', self.call('open1')+'synthetic first')
        self.outcomes['LIVE1'] = 'FAILED'
        self.call('seal1', refuse=True)
        self.outcomes.clear()
        self.call('seal1')
        for status in ('RUNNING', 'FAILED', 'OPEN', None):
            self.outcomes['LIVE1'] = status
            self.call('open2', refuse=True)
        self.outcomes['LIVE1'] = 'PASS'
        self.attach('LIVE2', self.call('open2')+'synthetic second')
        self.outcomes['LIVE1'] = 'FAILED'
        self.call('seal2', refuse=True)
        self.outcomes['LIVE1'] = 'PASS'
        self.call('seal2')
        for key in ('LIVE2', 'LIVE1'):
            for status in ('RUNNING', 'FAILED', 'OPEN', None):
                self.outcomes[key] = status
                self.call('check', refuse=True)
            self.outcomes[key] = 'PASS'
        self.call('check')
        self.assertNotIn('PASS', self.ledger.read_text())

    def test_order_distinct_bodies_and_previous_observation(self):
        self.call('open2', refuse=True)
        self.call('seal1', refuse=True)
        first = self.call('open1')
        self.call('open1', refuse=True)
        self.attach('LIVE1', first)
        self.call('seal1', refuse=True)
        self.attach('LIVE1', first+'synthetic one')
        self.call('seal1')
        self.outcomes['LIVE1'] = 'PASS'
        second = self.call('open2')
        self.attach('LIVE2', second+'synthetic one')
        self.call('seal2', refuse=True)
        self.attach('LIVE2', second.replace(self.rows['LIVE1']['sha256'], 'a'*64)+'synthetic two')
        self.call('seal2', refuse=True)
        self.call('check', refuse=True)
        self.attach('LIVE2', second+'synthetic two')
        self.call('seal2')
        self.outcomes['LIVE2'] = 'PASS'
        self.call('seal2', refuse=True)
        self.call('check')

    def test_sealed_files_cannot_be_substituted_even_with_updated_ledger(self):
        self.collect()
        for key in self.rows:
            path = self.evidence/(key+'.txt')
            original = path.read_text()
            self.attach(key, original+' altered')
            self.call('check', refuse=True)
            self.attach(key, original)
            target = self.root/'outside'
            path.rename(target)
            path.symlink_to(target)
            self.call('check', refuse=True)
            path.unlink()
            target.rename(path)
        self.call('check')

    def test_switch_intent_survives_relabelled_inputs_before_first_pass(self):
        for path, attr in ((self.inventory, 'digest'), (self.manifest, 'candidate')):
            original = path.read_bytes()
            path.write_bytes(original+b' ')
            setattr(self, attr, checksum(path))
            self.save()
            self.call('open1', refuse=True)
            path.write_bytes(original)
            setattr(self, attr, checksum(path))
            self.save()
        self.collect()

    def test_exact_frozen_inputs_and_running_comparison(self):
        self.collect()
        for path in (self.inventory, self.manifest):
            original = path.read_bytes()
            path.write_bytes(original+b' ')
            self.call('check', refuse=True)
            path.write_bytes(original)
        for key, changed in (('backend_pid', 124), ('source', {}), ('protocol', True),
                             ('backend_sha256', '1'*64)):
            with patch.dict(self.active, {key: changed}):
                self.call('check', refuse=True)
        self.call('check')
        self.assertEqual(checksum(self.manifest), self.candidate)
        self.assertEqual(checksum(self.inventory), self.digest)

    def test_interrupted_switch_and_rollback_to_identical_bytes(self):
        self.collect()
        old = self.generation
        stale = [(self.evidence/(key+'.txt')).read_text() for key in self.rows]
        replica = Replica(self.root)
        prior = replica.state()
        self.generation = self.call('begin').strip()
        self.call('check', generation=old, refuse=True)
        self.call('check', refuse=True)
        link = replica.link

        def interrupt(slot, tag):
            link(slot, tag)
            raise KeyboardInterrupt

        with patch.object(replica, 'link', side_effect=interrupt), self.assertRaises(KeyboardInterrupt):
            replica.change('previous', 'candidate')
        self.assertNotEqual(prior, replica.state())
        self.call('check', refuse=True)
        self.generation = self.call('begin').strip()
        replica.restore_interrupted('previous', 'candidate')
        self.assertEqual(prior, replica.state())
        self.assertNotEqual(self.generation, old)
        self.call('check', refuse=True)
        self.call('open1', refuse=True)
        self.reset_rows()
        fresh = self.call('open1')
        self.attach('LIVE1', stale[0])
        self.call('seal1', refuse=True)
        self.attach('LIVE1', fresh+'synthetic repeat one')
        self.call('seal1')
        self.outcomes['LIVE1'] = 'PASS'
        fresh = self.call('open2')
        self.attach('LIVE2', stale[1])
        self.call('seal2', refuse=True)
        self.attach('LIVE2', fresh+'synthetic repeat two')
        self.call('seal2')
        self.outcomes['LIVE2'] = 'PASS'
        self.call('check')

    def test_competing_deployment_and_restored_state(self):
        self.collect()
        record, = self.private.iterdir()
        restored = record.read_bytes()
        winner = self.call('begin').strip()
        for owner in ('initial', self.generation):
            self.call('begin', generation=owner, refuse=True)
        self.call('check', refuse=True)
        record.write_bytes(restored)
        self.call('check', generation=winner, refuse=True)
        record.unlink()
        self.call('check', generation=winner, refuse=True)


if __name__ == '__main__':
    unittest.main()
