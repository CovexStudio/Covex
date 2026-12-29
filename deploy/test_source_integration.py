"""Offline publication checks using an isolated Git object database."""
import os
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest

import check_source_integration as gate


class VerificationCommands(unittest.TestCase):
    def test_direct_checks_run_their_assertions(self):
        for name, case in (
            ('test_public_roadmap.py', 'test_exact_metadata_chunks_social_image_and_second_read'),
            ('test_dependency_inventory.py', 'test_workspace_locks_and_privileged_packages'),
        ):
            with self.subTest(script=name):
                result = subprocess.run(
                    [sys.executable, '-B', str(Path(__file__).with_name(name)), '-v'],
                    text=True, capture_output=True, timeout=30,
                )
                output = result.stdout + result.stderr
                self.assertEqual(result.returncode, 0, output)
                self.assertRegex(output, rf'(?m)^{case} .* \.\.\. ok$')
                self.assertRegex(output, r'Ran [1-9]\d* tests? in ')


class IntegrationTests(unittest.TestCase):
    def git(self, *args):
        env = dict(PATH=os.environ['PATH'], HOME=str(self.repo), GIT_CONFIG_NOSYSTEM='1',
                   GIT_AUTHOR_NAME='Fixture', GIT_AUTHOR_EMAIL='fixture@localhost',
                   GIT_COMMITTER_NAME='Fixture', GIT_COMMITTER_EMAIL='fixture@localhost')
        return subprocess.check_output(['git', *args], cwd=self.repo, env=env).decode().strip()

    def commit(self, *parents):
        self.git('add', '--all')
        args = [item for parent in parents for item in ('-p', parent)]
        return self.git('commit-tree', self.git('write-tree'), *args, '-m', 'local fixture')

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.repo = Path(work.name)
        self.git('init', '-q', '--initial-branch=main')
        self.workflow = self.repo/'.github/workflows/review.yml'
        self.workflow.parent.mkdir(parents=True)
        self.workflow.write_text('on: pull_request\n')
        self.asset = self.repo/'public.js'
        self.asset.write_text('original')
        self.base = self.commit()
        self.git('update-ref', 'refs/heads/main', self.base)
        self.asset.write_text('reviewed')
        intermediate = self.commit(self.base)
        self.script = self.repo/'check.sh'
        self.script.write_text('#!/bin/sh\nexit 0\n')
        self.script.chmod(0o755)
        self.head = self.commit(intermediate)
        self.approved = gate.review(self.repo, 'Covex', self.base, self.head)

    def verify(self, actual):
        return gate.compare(self.repo, 'Covex', self.approved, self.base, actual)

    def test_exact_fast_forward_merge_and_squash(self):
        for result in (self.head, self.commit(self.base, self.head), self.commit(self.base)):
            with self.subTest(result=result):
                proof = self.verify(result)
                self.assertEqual(proof['revision'], result)
                self.assertEqual(proof['tree'], self.git('rev-parse', self.head+'^{tree}'))
                self.assertEqual(proof['containsReviewedHead'], len(self.git('rev-list','--parents','-1',result).split()) == 3 or result == self.head)
                self.assertFalse(proof['releaseEligible'])

    def test_missing_intended_change_names_the_file_without_contents(self):
        self.asset.write_text('original')
        with self.assertRaisesRegex(ValueError, 'missing change.*public.js'):
            self.verify(self.commit(self.base))

    def test_extra_file_and_deleted_script(self):
        self.script.unlink()
        (self.repo/'extra.txt').write_text('private fixture contents')
        with self.assertRaisesRegex(ValueError, 'check.sh.*extra.txt') as caught:
            self.verify(self.commit(self.base))
        self.assertNotIn('private fixture contents', str(caught.exception))

    def test_mode_change(self):
        self.script.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'check.sh'):
            self.verify(self.commit(self.base))

    def test_changed_workflow_or_added_trigger(self):
        for path in (self.workflow, self.workflow.parent/'another.yml'):
            path.write_text('on: push\n')
            with self.assertRaisesRegex(ValueError, 'workflow.*'+path.name):
                self.verify(self.commit(self.base))
            self.workflow.write_text('on: pull_request\n')

    def test_later_revert_does_not_pass_on_ancestry(self):
        self.asset.write_text('original')
        with self.assertRaisesRegex(ValueError, 'missing change'):
            self.verify(self.commit(self.head))

    def test_missing_base_or_independent_history(self):
        with self.assertRaisesRegex(ValueError, 'base'):
            gate.compare(self.repo, 'Covex', self.approved, self.head, self.head)
        (self.repo/'independent').write_text('other root')
        with self.assertRaisesRegex(ValueError, 'ancestry'):
            self.verify(self.commit())

    def test_rejects_mixed_repository_or_stale_manifest(self):
        with self.assertRaisesRegex(ValueError, 'repository'):
            gate.compare(self.repo,'Covex-Wallet',self.approved,self.base,self.head)
        for key in ('tree', 'workflows', 'changes'):
            with self.assertRaises(ValueError):
                gate.compare(self.repo,'Covex',{**self.approved,key:None},self.base,self.head)

    def test_rejects_symbolic_objects_and_non_commits(self):
        for obj in ('HEAD', 'main', self.head[:7], self.head+'^', self.approved['tree']):
            with self.assertRaises(ValueError):
                self.verify(obj)

    def test_edited_or_unpinned_private_file(self):
        import json
        policy = self.repo/'fixture.json'
        policy.write_text(json.dumps(self.approved))
        from release_set import checksum
        pin = checksum(policy)
        self.assertEqual(gate.pinned(policy,pin), self.approved)
        policy.write_text(json.dumps({**self.approved,'tree':self.base}))
        with self.assertRaisesRegex(ValueError, 'digest'):
            gate.pinned(policy,pin)


if __name__ == '__main__':
    unittest.main()
