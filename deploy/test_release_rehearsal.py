"""Rehearse release locking and rollback on a private filesystem replica only."""
import fcntl
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from release_set import checksum, inventory, require


class Replica:
    """No caller-supplied paths, network or system service operations."""

    def __init__(self, base, *, reviewed=None):
        self.base = base
        self.checkpoint = base/'interrupted.json'
        self.slots = ('wallet', 'backend', 'site')
        self.records = base/'records'
        if reviewed is not None:
            self.pins = reviewed
            return
        self.pins = {}
        for tag in ('previous', 'candidate', 'concurrent'):
            tree = base/tag
            tree.mkdir()
            for slot in self.slots:
                (tree/slot).write_text(tag + '/' + slot)
            (tree/'compatibility.json').write_text(json.dumps({'schema': 1, 'protocol': 1}))
            self.pins[tag] = inventory(tree)
        for slot in self.slots:
            self.link(slot, 'previous')
        self.records.write_bytes(b'independent fixture')

    def validate(self, tag):
        require(tag in self.pins and inventory(self.base/tag) == self.pins[tag], 'Bad release bytes')
        compatibility = json.loads((self.base/tag/'compatibility.json').read_text())
        require(compatibility == {'schema': 1, 'protocol': 1}
                and all(type(value) is int for value in compatibility.values()), 'Incompatible target')

    def link(self, slot, tag):
        with tempfile.TemporaryDirectory(dir=self.base) as tmp:
            link = Path(tmp)/slot
            link.symlink_to(tag+'/'+slot)
            os.replace(link, self.base/slot)

    def state(self):
        return tuple(os.readlink(self.base/s) for s in self.slots)

    def lock(self):
        handle = (self.base/'deployment.lock').open('a')
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return handle
        except BaseException:
            handle.close()
            raise

    def prefix(self, prior, candidate, count):
        return tuple((candidate if i < count else prior)+'/'+slot for i, slot in enumerate(self.slots))

    def intent(self, prior, candidate, index):
        # The two legal states straddle a single atomic replacement. Never
        # reconstruct the approved inventory by reading interrupted files.
        return json.dumps(dict(prior=prior, candidate=candidate, index=index,
                               before=self.pins[prior], after=self.pins[candidate]),
                          sort_keys=True).encode()

    def move(self, prior, candidate, index, *, restoring=False):
        expected = self.prefix(prior, candidate, index + int(restoring))
        require(self.state() == expected, 'Unexpected active release')
        with tempfile.NamedTemporaryFile(dir=self.base, delete=False) as proof:
            proof.write(self.intent(prior, candidate, index))
            proof.flush()
            os.fsync(proof.fileno())
        os.replace(proof.name, self.checkpoint)
        target = prior if restoring else candidate
        slot = self.slots[index]
        self.link(slot, target)
        require(checksum(self.base/target/slot) == self.pins[target][slot], 'Switch mismatch')
        require(self.state() == self.prefix(prior, candidate, index + int(not restoring)),
                'Unexpected active release')

    def restore_interrupted(self, prior, candidate):
        with self.lock():
            self.restore_locked(prior, candidate)

    def restore_locked(self, prior, candidate):
        self.validate(prior)
        self.validate(candidate)
        require(self.checkpoint.is_file() and not self.checkpoint.is_symlink(),
                'Missing interruption checkpoint')
        proof = self.checkpoint.read_bytes()
        index = next((i for i in range(len(self.slots))
                      if proof == self.intent(prior, candidate, i)), None)
        require(index is not None, 'Unverified interruption checkpoint')
        current = self.state()
        count = next((n for n in (index, index + 1)
                      if current == self.prefix(prior, candidate, n)), None)
        require(count is not None, 'Unexpected active release')
        for i in reversed(range(count)):
            self.move(prior, candidate, i, restoring=True)
        require(self.state() == self.prefix(prior, candidate, 0), 'Incomplete rollback')
        self.checkpoint.unlink()

    def change(self, prior, next_tag, fail_after=None):
        with self.lock():
            require(not self.checkpoint.exists() and not self.checkpoint.is_symlink(),
                    'Resolve interrupted change first')
            self.validate(prior)
            self.validate(next_tag)
            require(prior != next_tag and self.state() == self.prefix(prior, next_tag, 0),
                    'Unexpected active release')
            try:
                for i, slot in enumerate(self.slots):
                    self.move(prior, next_tag, i)
                    if slot == fail_after:
                        raise RuntimeError('Synthetic post-switch health failure')
            except Exception:
                if self.checkpoint.exists():
                    self.restore_locked(prior, next_tag)
                raise
            self.checkpoint.unlink()


class RollbackTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.r = Replica(Path(tmp.name))
        self.start = self.r.state()
        self.records = checksum(self.r.records)

    def tearDown(self):
        self.assertEqual(self.records, checksum(self.r.records))

    def interrupt(self, after):
        install = self.r.link

        def stop(slot, tag):
            install(slot, tag)
            if slot == after:
                raise KeyboardInterrupt('interrupted between link and verification')

        with patch.object(self.r, 'link', side_effect=stop), self.assertRaises(KeyboardInterrupt):
            self.r.change('previous', 'candidate')

    def test_interrupted_switch_leaves_proof_for_explicit_restore(self):
        for slot in self.r.slots:
            with self.subTest(slot=slot):
                approved = json.loads(json.dumps(self.r.pins))
                self.interrupt(slot)
                self.r = Replica(self.r.base, reviewed=approved)
                before = self.r.state()
                self.assertNotEqual(before, self.start)
                with self.assertRaises(ValueError):
                    self.r.change('candidate', 'previous')
                self.assertEqual(self.r.state(), before)
                self.r.restore_interrupted('previous', 'candidate')
                self.assertEqual(self.r.state(), self.start)
                self.assertFalse(self.r.checkpoint.exists())
                with self.assertRaises(ValueError):
                    self.r.restore_interrupted('previous', 'candidate')

    def test_restore_survives_a_second_interruption(self):
        self.interrupt('backend')
        install = self.r.link

        def stop(slot, tag):
            install(slot, tag)
            raise KeyboardInterrupt()

        with patch.object(self.r, 'link', side_effect=stop), self.assertRaises(KeyboardInterrupt):
            self.r.restore_interrupted('previous', 'candidate')
        self.assertEqual(self.r.state(), ('candidate/wallet', *self.start[1:]))
        self.r.restore_interrupted('previous', 'candidate')
        self.assertEqual(self.r.state(), self.start)

    def test_interrupted_restore_checks_both_pins_and_history_before_switch(self):
        self.interrupt('wallet')
        before = self.r.state()
        for tag in ('candidate', 'previous'):
            path = self.r.base/tag/'backend'
            approved = path.read_bytes()
            path.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'Bad release bytes'):
                self.r.restore_interrupted('previous', 'candidate')
            self.assertEqual(before, self.r.state())
            path.write_bytes(approved)
        with self.r.lock(), self.assertRaises(BlockingIOError):
            self.r.restore_interrupted('previous', 'candidate')
        with self.assertRaises(ValueError):
            self.r.restore_interrupted('previous', 'concurrent')
        self.r.checkpoint.write_text('{}')
        with self.assertRaises(ValueError):
            self.r.restore_interrupted('previous', 'candidate')
        self.assertEqual(before, self.r.state())

    def test_interrupted_restore_rejects_later_owner_and_out_of_order_links(self):
        self.interrupt('wallet')
        for tag in ('candidate', 'concurrent'):
            self.r.link('site', tag)
            changed = self.r.state()
            with self.assertRaisesRegex(ValueError, 'Unexpected active'):
                self.r.restore_interrupted('previous', 'candidate')
            self.assertEqual(self.r.state(), changed)

    def test_release_checks_precede_any_switch_and_leave_prior_readable(self):
        # Exercise the actual staged-byte and review gate on the synthetic
        # release. Keep this rehearsal entirely inside two temporary trees.
        from test_release_set import ReleaseTests
        stage = ReleaseTests()
        self.addCleanup(stage.doCleanups)
        stage.setUp()
        samples = {'site': 'site/roadmap/index.html', 'wallet': 'wallet/sw.js',
                   'backend': 'bin/covex-backend'}
        candidate = self.r.base/'candidate'
        for slot, member in samples.items():
            (candidate/slot).write_bytes((stage.stage/member).read_bytes())
        self.r.pins['candidate'] = inventory(candidate)

        def promote():
            stage.verify()
            for slot, member in samples.items():
                self.assertEqual((candidate/slot).read_bytes(), (stage.stage/member).read_bytes())
            self.r.change('previous', 'candidate')

        checks = stage.checks['Covex']['checks']
        name = 'Authoring and exchange'
        run = checks.pop(name)
        with patch.object(self.r, 'move', wraps=self.r.move) as move:
            for cause, changes in [('missing', None), ('failed', {'conclusion': 'failure'}),
                                   ('wrong revision', {'sha': 'f'*40})]:
                with self.subTest(cause=cause):
                    if changes:
                        checks[name] = dict(run, **changes)
                    message = 'Unverified check' if changes else 'Missing required'
                    with self.assertRaisesRegex(ValueError, message):
                        promote()
                    move.assert_not_called()
                    self.assertFalse(self.r.checkpoint.exists())
                    self.assertEqual(self.r.state(), self.start)
                    self.r.validate('previous')
                    for slot in self.r.slots:
                        self.assertEqual((self.r.base/slot).read_text(), 'previous/'+slot)
            checks[name] = run
            promote()
            self.assertEqual(move.call_count, len(samples))
            for slot, member in samples.items():
                self.assertEqual((self.r.base/slot).read_bytes(), (stage.stage/member).read_bytes())

    def test_partial_and_complete_health_failure(self):
        for slot in self.r.slots:
            with self.subTest(slot=slot), self.assertRaisesRegex(RuntimeError, 'health failure'):
                self.r.change('previous', 'candidate', slot)
            self.assertEqual(self.start, self.r.state())
            self.r.validate('previous')

    def test_bad_backup_is_not_installed(self):
        self.r.change('previous', 'candidate')
        serving = self.r.state()
        (self.r.base/'previous/backend').write_text('drift')
        with self.assertRaisesRegex(ValueError, 'Bad release'):
            self.r.change('candidate', 'previous')
        self.assertEqual(serving, self.r.state())

    def test_schema_incompatible_even_with_approved_hash(self):
        previous = self.r.base/'previous'
        self.r.change('previous', 'candidate')
        serving = self.r.state()
        (previous/'compatibility.json').write_text('{"schema":0,"protocol":1}')
        self.r.pins['previous'] = inventory(previous)
        with self.assertRaisesRegex(ValueError, 'Incompatible'):
            self.r.change('candidate', 'previous')
        self.assertEqual(serving, self.r.state())

    def test_boolean_versions_are_not_supported_schema_numbers(self):
        previous = self.r.base/'previous'
        self.r.change('previous', 'candidate')
        serving = self.r.state()
        (previous/'compatibility.json').write_text('{"schema":true,"protocol":true}')
        self.r.pins['previous'] = inventory(previous)
        with self.assertRaisesRegex(ValueError, 'Incompatible'):
            self.r.change('candidate', 'previous')
        self.assertEqual(self.r.state(), serving)

    def test_competing_switch_wins_over_stale_rollback(self):
        self.r.change('previous', 'candidate')
        self.r.change('candidate', 'concurrent')
        newer = self.r.state()
        with self.assertRaisesRegex(ValueError, 'Unexpected active'):
            self.r.change('candidate', 'previous')
        self.assertEqual(newer, self.r.state())

    def test_exclusive_lock_covers_first_switch(self):
        with self.r.lock(), self.assertRaises(BlockingIOError):
            self.r.change('previous', 'candidate')
        self.assertEqual(self.start, self.r.state())

    def test_complete_reversal(self):
        self.r.change('previous', 'candidate')
        self.r.change('candidate', 'previous')
        self.assertEqual(self.start, self.r.state())


if __name__ == '__main__':
    unittest.main()
