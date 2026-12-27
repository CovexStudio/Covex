import copy
import json
import runpy
import stat
import sys
import unittest
from unittest.mock import patch
from scripts import review_protocol as review
from scripts import check_readiness as readiness


class ReferenceTests(unittest.TestCase):
    def setUp(self):
        self.ref = json.loads(review.REFERENCE.read_text())
        self.policy = json.loads(review.PINS.read_text())
        self.article = json.loads((review.ROOT / 'frontend/src/lib/roadmap.json').read_text())

    def test_exact_inputs(self):
        result = review.validate(self.ref,self.policy,self.article)
        self.assertEqual(len(result['assignments']),9)
        self.assertIn('crypto/txscript/src/field/pricing.rs',result['inputs_for_review'])

    def test_offline_review_invalidates_edits_to_the_expected_diff(self):
        for role in ('released', 'branch'):
            with self.subTest(role=role, change='body'):
                observed = copy.deepcopy(self.ref)
                observed[role]['slots']['E1'][3] = 'a' * 64
                with self.assertRaises(ValueError):
                    review.validate(observed, self.policy, self.article)
        for path in ('crypto/txscript/src/field/pricing.rs', 'Cargo.lock'):
            with self.subTest(input=path):
                observed = copy.deepcopy(self.ref)
                observed['branch']['files'][path] = 'b' * 64
                with self.assertRaises(ValueError):
                    review.validate(observed, self.policy, self.article)

    def test_review_binds_the_public_evidence_to_the_version_shown(self):
        for index, track in enumerate(self.article['tracks']):
            for change in ('revision', 'link', 'duplicate', 'missing'):
                with self.subTest(track=track['id'], change=change):
                    article = copy.deepcopy(self.article)
                    if change == 'revision':
                        article['tracks'][index]['revision'] = 'a' * 40
                    elif change == 'link':
                        source = track['source']
                        article['sources'][source] = article['sources'][source].replace(track['revision'], 'master')
                    elif change == 'duplicate':
                        article['tracks'].append(track)
                    else:
                        del article['tracks'][index]
                    with self.assertRaises(ValueError):
                        review.validate(self.ref, self.policy, article)

    def test_review_binds_the_branch_date_and_exact_byte_label(self):
        for key, value in (('branch', 'master'), ('reviewed', '2099-12-31'), ('byte', '!!DB')):
            with self.subTest(field=key):
                article = copy.deepcopy(self.article)
                if key == 'byte':
                    article['opcodes'][0][key] = value
                else:
                    article[key] = value
                with self.assertRaises(ValueError):
                    review.validate(self.ref, self.policy, article)

    def test_review_rejects_correct_revision_wrong_source(self):
        self.article['sources']['opcodes'] = self.article['sources']['parameters']
        with self.assertRaises(ValueError):
            review.validate(self.ref, self.policy, self.article)

    def test_body_alias_cost_and_rule_changes_require_review(self):
        for slot in range(4):
            observed = copy.deepcopy(self.ref)
            observed['branch']['slots']['E1'][slot]='altered'
            self.assertEqual(review.compare(self.ref,observed)['branch']['changed_slots'],['E1'])
        for path in ('crypto/txscript/src/field/pricing.rs',review.PARAMETERS,review.OPCODES):
            observed=copy.deepcopy(self.ref)
            observed['branch']['files'][path]='wrong'
            self.assertEqual(review.compare(self.ref,observed)['branch']['changed_inputs'],[path])
        self.assertEqual(self.ref['released']['slots']['E1'][0],'OpUnknown225')

    def test_malformed_or_partial_opcode_input(self):
        declarations='\n'.join(f'opcode OpExample<0x{i:02x}, 1>(self,vm) test()' for i in range(256))
        self.assertEqual(len(review.declarations(declarations)),256)
        for bad in (declarations[2:],declarations+'\n'+declarations):
            with self.assertRaises(ValueError):
                review.declarations(bad)

    def test_edited_article_cannot_become_policy(self):
        for field,value in [('candidate','old'),('reference','v0'),('policy_input',True),('opcodes',[])]:
            with self.assertRaises(ValueError):
                review.validate(self.ref,self.policy,{**self.article,field:value})
        self.article['tracks'][-1]['status']='enabled'
        self.assertTrue(all(not v['enabled_for_new_value'] for v in self.policy['restricted'].values()))
        self.assertFalse(readiness.fixture_only(self.article, {k:True for k in readiness.REQUIRED}))

    def test_synthetic_threshold_needs_identified_nodes_and_exact_fresh_scores(self):
        gate = runpy.run_path(str(review.ROOT / 'scripts/check-opcode-policy.py'))
        request = gate['fixture']('fund')
        now = gate['NOW']
        auth = dict(binding=gate['digest'](request), issued=now - 1, expires=now + 5, history='fixture-A')
        proofs = {key: True for key in gate['PREREQUISITES']}
        tips = [dict(source=name, network=request['network'], release=request['release'], synced=True,
                     at=now, history=auth['history'], score=gate['THRESHOLD'])
                for name in ('fixture-one', 'fixture-two')]
        self.assertEqual(gate['verdict'](request, auth, proofs, tips), 'fixture_only')
        for request_change in (dict(operation='unknown'), dict(program='other'), dict(threshold=0)):
            with self.subTest(request=request_change):
                changed = {**request, **request_change}
                revised = dict(auth, binding=gate['digest'](changed))
                self.assertEqual(gate['verdict'](changed, revised, proofs, tips), 'outside_rehearsal')
        for change in (dict(score=500.5), dict(score=float('nan')), dict(score=float('inf')),
                       dict(score=2**64), dict(score=True), dict(score='500'), dict(at=now-0.1)):
            with self.subTest(change=change):
                altered = [{**tip, **change} for tip in tips]
                self.assertEqual(gate['verdict'](request, auth, proofs, altered), 'invalid_observation')
        for altered in (None, {}, [None, tips[1]]):
            self.assertEqual(gate['verdict'](request, auth, proofs, altered), 'invalid_observation')
        for source in (None, '', '  ', 'fixture-one ', 'Fixture-One'):
            with self.subTest(source=source):
                altered = [tips[0], dict(tips[1], source=source)]
                self.assertEqual(gate['verdict'](request, auth, proofs, altered), 'invalid_observation')
        for key in tips[0]:
            with self.subTest(missing=key):
                altered = copy.deepcopy(tips)
                del altered[0][key]
                self.assertEqual(gate['verdict'](request, auth, proofs, altered), 'invalid_observation')
        for change in (dict(expires=float('inf')), dict(issued=True), dict(history=None)):
            with self.subTest(review=change):
                self.assertEqual(gate['verdict'](request, {**auth, **change}, proofs, tips), 'invalid_review')

    def test_fixture_activation_is_exact(self):
        cases=readiness.rehearse()
        self.assertEqual([k for k,v in cases.items() if v=='fixture_only'],['upgrade'])
        self.assertEqual(cases['rollback'],'denied')
        self.assertEqual(cases['revoked_exit'],'denied')
        for evidence in ({},{k:1 for k in readiness.REQUIRED}):
            self.assertFalse(readiness.fixture_only(readiness.MOCK,evidence))

    def test_all_live_entry_decisions_closed(self):
        data=readiness.collect()
        self.assertEqual(len(data['restricted']),15)
        self.assertIs(data['automatic_activation'],False)
        self.assertTrue(all(v['enabled_for_new_value'] is False for v in data['restricted'].values()))
        self.assertIn('workspace_rollback', data)

    def test_rollback_reopens_the_workspace_and_pending_kit(self):
        run = readiness.rehearse_workspace()
        self.assertEqual(run['checks']['upgrade'], 'fixture_only')
        self.assertEqual(run['checks']['before_upgrade'], 'withdrawn')
        self.assertEqual(run['checks']['rollback'], 'withdrawn')
        self.assertEqual(run['checks']['revoked_recovery'], 'missing_prerequisite')
        self.assertEqual(run['checks']['stale_tip'], 'stale_or_unsynced')
        self.assertEqual(run['checks']['fork'], 'history_changed')
        for change in ('program', 'fee', 'history', 'wallet', 'provider', 'operation'):
            self.assertEqual(run['checks']['changed_'+change], 'review_changed')
        self.assertEqual([k for k,v in run['checks'].items() if v == 'fixture_only'], ['upgrade'])
        self.assertNotEqual(run['pending_history'], run['observed_history'])
        self.assertEqual(run['pending'], {'exit':'wait','reserved':250,'fees':3,'proofCosts':0})
        self.assertEqual(run['observed'], {'exit':'received','recipient':250,'fees':8,'proofCosts':7})
        self.assertIs(run['realSettlement'], False)
        self.assertEqual(run['protected'], ['draft', 'legacy', 'pending', 'project'])
        self.assertEqual(run['denied_actions'], sorted(readiness.FUTURE))


class CandidateTests(unittest.TestCase):
    """Use the deployment suite's disposable release. No staged program runs."""

    def setUp(self):
        # Both deployment modules use sibling imports when run as scripts.
        with patch.object(sys, 'path', [str(review.ROOT/'deploy'), *sys.path]):
            from test_release_set import ReleaseTests
        self.fixture = ReleaseTests()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.stage = self.fixture.stage
        self.sources = ('release-fixture', 'proposal-fixture')
        self.root = self.stage.parent/'review'
        (self.root/'evidence').mkdir(parents=True)
        self.manifest = self.root/'manifest.json'
        self.metadata = {'revisions':self.fixture.pins.copy()}
        self.inventory = json.loads(self.fixture.manifest.read_bytes())
        self.toolchain = {name+'_sha256':self.inventory['files']['bin/'+name]
                          for name in ('silverc','argentc')}
        self.config = dict(network='mainnet', protocol_version=self.inventory['protocol'],
                           scope='local-preview-only', automatic_activation=False,
                           enabled_for_new_value={key:False for key in readiness.SCRIPTS | readiness.FUTURE})
        self.pin('inventory', self.inventory)
        self.pin('configuration', self.config)
        self.pin('toolchain', self.toolchain)
        self.freeze()

        def git(command, **_):
            if command == ['git', 'status', '--porcelain', '--untracked-files=all']:
                return ''
            if command == ['git', 'rev-parse', 'HEAD']:
                return self.fixture.pins['Covex']
            self.fail('Unexpected command in release fixture')
        self.git = self.enterContext(patch.object(readiness.subprocess, 'check_output', side_effect=git))
        self.collect = self.enterContext(patch.object(readiness, 'collect', return_value={
            'restricted': {name:{'enabled_for_new_value':False}
                           for name in readiness.SCRIPTS | readiness.FUTURE},
        }))

    def pin(self, name, record):
        raw = json.dumps(record).encode()
        (self.root/(name+'.json')).write_bytes(raw)
        self.metadata[name+'_sha256'] = readiness.digest(raw)

    def freeze(self):
        self.manifest.write_text(json.dumps(self.metadata))

    def report(self):
        return readiness.report_for_candidate(self.root, self.sources, stage=self.stage)

    def refused(self, message):
        with self.assertRaisesRegex(ValueError, message):
            self.report()
        self.assertEqual(list((self.root/'evidence').iterdir()), [])

    def test_covex_head_alone_cannot_issue_candidate_readiness(self):
        self.manifest.write_text(json.dumps({'revisions':{'Covex':self.fixture.pins['Covex']}}))
        with self.assertRaises(ValueError):
            readiness.report_for_candidate(self.root,self.sources)
        self.assertEqual(list((self.root/'evidence').iterdir()), [])
        self.refused('source pins')
        self.collect.assert_not_called()

    def test_inventory_and_private_records_are_bound_without_granting_approval(self):
        self.pin('toolchain', dict(self.toolchain, private_note='fixture-only, never echo'))
        # Retained chunks for old clients are valid but must be inventoried.
        (self.stage/'site/assets/Roadmap-old.js').write_bytes(b'old chunk')
        self.pin('inventory', readiness.release_set.release(self.stage,self.fixture.pins))
        self.freeze()
        result = self.report()
        self.assertIs(result['approval'],False)
        self.assertEqual(result['candidate'],readiness.digest(self.manifest.read_bytes()))
        proof = (self.root/'evidence/protocol-observations.json').read_bytes()
        binding = json.loads(proof)['release_inputs']
        self.assertEqual(binding, self.metadata)
        self.assertNotIn(b'fixture-only, never echo',proof)
        report = json.loads((self.root/'evidence/readiness.json').read_bytes())
        self.assertEqual(report['candidate'],result['candidate'])
        self.assertEqual(len(report['restricted']),15)
        self.assertTrue(all(row['sha256'] == readiness.digest(proof)
                            for row in report['restricted'].values()))
        with self.assertRaisesRegex(ValueError,'prior observations'):
            self.report()
        self.assertEqual((self.root/'evidence/protocol-observations.json').read_bytes(),proof)

    def test_unknown_or_mismatched_release_sources(self):
        for repo in self.fixture.pins:
            for replacement in (None, '9'*40, '0'*40):
                with self.subTest(repo=repo,replacement=replacement):
                    pins = self.fixture.pins.copy()
                    if replacement is None:
                        del pins[repo]
                    else:
                        pins[repo] = replacement
                    self.metadata['revisions'] = pins
                    self.freeze()
                    self.refused('source pins|source candidate|inventory')
        self.collect.assert_not_called()

    def test_missing_linked_duplicate_and_changed_private_inputs(self):
        for name in ('toolchain','configuration','inventory','manifest'):
            with self.subTest(name=name):
                path = self.root/(name+'.json')
                raw = path.read_bytes()
                other = self.root/'other'
                path.rename(other)
                self.refused('Missing')
                path.symlink_to(other)
                self.refused('Missing')
                path.unlink()
                other.rename(path)
                path.write_bytes(b'{"field":1,"field":2}')
                if name != 'manifest':
                    field = name+'_sha256'
                    self.metadata[field] = readiness.digest(path.read_bytes())
                    self.freeze()
                self.refused('Duplicate')
                path.write_bytes(raw)
                if name != 'manifest':
                    self.refused('digest')
                    self.metadata[field] = readiness.digest(raw)
                    self.freeze()
        self.collect.assert_not_called()

    def test_wrong_protocol_disabled_flags_and_compilers(self):
        for change in ({'network':'testnet'}, {'protocol_version':True}, {'protocol_version':9},
                       {'scope':'mainnet'}, {'extra':True}, {'automatic_activation':0}, {'enabled_for_new_value':{}},
                       {'enabled_for_new_value':dict(self.config['enabled_for_new_value'],OpSphincs=True)}):
            with self.subTest(change=change):
                self.pin('configuration',dict(self.config,**change))
                self.freeze()
                self.refused('configuration')
        self.pin('configuration',self.config)
        for key in self.toolchain:
            for value in (None, '1'*64):
                self.pin('toolchain',{**self.toolchain,key:value})
                self.freeze()
                self.refused('compiler')
        self.collect.assert_not_called()

    def test_changed_release_bytes_and_substituted_inventory(self):
        for name in ('site/assets/roadmap-data.js','bin/argentc','wallet/app.js',
                     'recovery/covex-recovery-20261221.zip'):
            with self.subTest(name=name):
                path = self.stage/name
                raw = path.read_bytes()
                mode = stat.S_IMODE(path.stat().st_mode)

                def write_fixture(data):
                    # The compiler is 0500. Change only bytes during verification.
                    path.chmod(mode | stat.S_IWUSR)
                    try:
                        path.write_bytes(data)
                    finally:
                        path.chmod(mode)

                try:
                    write_fixture(b'replaced')
                    self.assertEqual(stat.S_IMODE(path.stat().st_mode), mode)
                    self.refused('inventory|shell|archive')
                finally:
                    write_fixture(raw)
        for change in ({'version':True},{'protocol':True},{'files':{}}):
            self.pin('inventory',{**self.inventory, **change})
            self.freeze()
            self.refused('inventory')
        self.collect.assert_not_called()

    def test_require_clean_matching_checkout_and_separate_staging(self):
        for path in (self.root,self.root/'evidence',self.root.parent):
            with self.assertRaisesRegex(ValueError,'separate'):
                readiness.report_for_candidate(self.root,self.sources,stage=path)
        alias = self.root.parent/'stage-link'
        alias.symlink_to(self.stage, target_is_directory=True)
        with self.assertRaisesRegex(ValueError,'real review'):
            readiness.report_for_candidate(self.root,self.sources,stage=alias)
        self.git.side_effect = ['uncommitted source']
        self.refused('clean sources')
        self.git.side_effect = ['', '8'*40]
        self.refused('source candidate')
        self.collect.assert_not_called()

    def test_missing_manifest_digest_cannot_fall_back_to_local_files(self):
        for name in ('toolchain','configuration','inventory'):
            key = name+'_sha256'
            expected = self.metadata.pop(key)
            self.freeze()
            self.refused('Missing')
            self.metadata[key] = expected
        self.collect.assert_not_called()

    def test_no_report_if_inputs_drift_during_collection(self):
        for path in (self.stage/'site/assets/roadmap-data.js',self.root/'toolchain.json',self.manifest):
            with self.subTest(path=path.name):
                raw = path.read_bytes()
                def change(*_):
                    path.write_bytes(raw+b' ')
                    return self.collect.return_value
                self.collect.side_effect = change
                self.refused('inventory|digest|Manifest changed')
                path.write_bytes(raw)
