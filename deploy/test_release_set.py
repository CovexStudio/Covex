"""Synthetic release records. All tests are offline and use disposable files."""
import ast
import hashlib
import json
from pathlib import Path
import re
import subprocess
import shutil
from unittest.mock import patch
import sys
import tempfile
import time
import unittest

import release_set as gate
from stage_contract_archive import stage


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.stage = root/'staging'
        self.pins = {name: str(n)*40 for n, name in enumerate(gate.REPOS, 1)}
        self.checks = {repo: dict(head=sha, protected_checks_satisfied=True, reviews_satisfied=True,
                                  required=[], checks={name: dict(id=45, sha=sha, conclusion='success')
                                                       for name in gate.CHECKS.get(repo, ())})
                       for repo, sha in self.pins.items()}
        for name in ('site','wallet','bin','recovery','site/tools'):
            (self.stage/name).mkdir(parents=True)
        for binary in ('covex-backend','toccata-exec','toccata-replay2','toccata-joined',
                       'toccata-meter','silverc','argentc','covex-submit-tx'):
            path = self.stage/'bin'/binary
            raw = ('synthetic '+binary).encode()
            if binary == 'covex-backend':
                raw += ('covex-backend-source['+self.pins['Covex']+']').encode()
            path.write_bytes(raw)
            path.chmod(0o500)
        # Put the unchanged verifier beside an independent synthetic archive pin.
        # The real public programs remain outside this repository.
        self.verifier = root/'release_set.py'
        shutil.copyfile(gate.__file__, self.verifier)
        self.archive = root/'contract-archive.sha256'
        pins = patch.object(gate, 'ARCHIVE', self.archive, create=True)
        pins.start()
        self.addCleanup(pins.stop)
        members = {
            'covenant-spec/index.json': b'{"kinds":{"example":{}}}',
            'covenant-spec/example.json': b'{"kind":"example"}',
            'covenant-src/manifest.json': b'{"files":{}}',
            'covenant-src/v/'+hashlib.sha256(b'example').hexdigest()+'.sil': b'example',
        }
        self.archive.write_text(''.join(hashlib.sha256(raw).hexdigest()+'  '+name+'\n'
                                        for name,raw in sorted(members.items())))
        for name,raw in members.items():
            dest = self.stage/'site'/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)
        pair = dict(commit='1'*40, wallet_commit='2'*40, release=True, dirty=False,
                    protocol_version=1, builtAt='2026-01-15T00:00:00Z')
        self.pair = pair
        site = self.stage/'site'
        for folder in ('roadmap','assets','og'):
            (site/folder).mkdir()
        entry = '<script type="module" src="/assets/index-new.js"></script>'
        (site/'index.html').write_text(entry)
        url = 'https://covex.studio/roadmap'
        (site/'sitemap.xml').write_text(f'<urlset><url><loc>{url}</loc></url></urlset>')
        (site/'roadmap/index.html').write_text(f'''<head>
          <meta name="robots" content="index, follow">
          <link rel="canonical" href="{url}">
          <meta property="og:url" content="{url}">
          <meta property="og:title" content="Roadmap, Covex">
          <meta name="twitter:title" content="Roadmap, Covex">
          <meta property="og:image" content="https://covex.studio/og/card.png">
          <meta name="twitter:image" content="https://covex.studio/og/card.png">
          <link data-route-entry rel="modulepreload" href="/assets/Roadmap-new.js">
          <link data-route-entry rel="preload" as="style" href="/assets/Roadmap-new.css">
          {entry}</head>''')
        (site/'og/card.png').write_bytes(b'test image')
        (site/'assets/index-new.js').write_text('["assets/Roadmap-new.js","assets/Roadmap-new.css"]')
        (site/'assets/Roadmap-new.js').write_text('import data from "./roadmap-data.js"')
        (site/'assets/roadmap-data.js').write_text('export default "reviewed"')
        (site/'assets/Roadmap-new.css').write_text('body{margin:0}')
        self.write('site/build-info.json', pair)
        self.write('site/release.json', dict(frontend_git='1'*40, wallet_commit='2'*40, network='mainnet',
                                            release=True, dirty=False, product='covex', generated_at=pair['builtAt']))
        # A previous browser may still need the old immutable filename.
        self.current = 'covex-recovery-20261227-r2.zip'
        self.previous = 'covex-recovery-20261221.zip'
        self.kits = root/'recovery-archives.sha256'
        kit_pins = patch.object(gate, 'RECOVERY', self.kits, create=True)
        kit_pins.start()
        self.addCleanup(kit_pins.stop)
        rows = []
        for name, body in ((self.previous,b'test kit'),(self.current,b'current test kit')):
            for base in ('recovery','site/tools'):
                (self.stage/base/name).write_bytes(body)
            rows.append(hashlib.sha256(body).hexdigest()+'  '+name+'\n')
        self.kits.write_text(''.join(rows))
        self.sidecar = site/'tools'/(self.current+'.sha256')
        self.sidecar.write_text(rows[-1])
        wallet = self.stage/'wallet'
        for name in (*gate.SHELL, 'sw.js'):
            (wallet/name).write_text('fixture abcdef012345 '+name)
        body = ''.join(gate.checksum(wallet/name)+'  '+name+'\n' for name in gate.SHELL)
        self.write('wallet/build-info.json', dict(pair, shell_hash='abcdef012345',
                   worker_sha256=gate.checksum(wallet/'sw.js'), shell_sha256=hashlib.sha256(body.encode()).hexdigest()))
        self.manifest = root/'manifest.json'
        self.manifest.write_text(json.dumps(gate.release(self.stage, self.pins)))
        self.digest = gate.checksum(self.manifest)
        self.profile = root/'runtime-fixture.json'
        self.runtime = dict(schema='covex.runtime-pair.v1', network='mainnet',
                            reviewed_at=int(time.time())-600, expires_at=int(time.time())+3600, builds=dict(
                                node_version='0.0.1-fixture', rpc_api_version=12, rpc_api_revision=3,
                                backend_commit=self.pins['Covex'],
                                engine_sha256=gate.checksum(self.stage/'bin/toccata-exec'),
                                replay_sha256=gate.checksum(self.stage/'bin/toccata-replay2'),
                                joined_sha256=gate.checksum(self.stage/'bin/toccata-joined'),
                                meter_sha256=gate.checksum(self.stage/'bin/toccata-meter'),
                                compiler_sha256=gate.checksum(self.stage/'bin/silverc'),
                                relay_sha256=gate.checksum(self.stage/'bin/covex-submit-tx')))
        self.profile.write_text(json.dumps(self.runtime))
        self.profile_digest = gate.checksum(self.profile)
        self.rules = {repo: dict(head=sha, required=[]) for repo,sha in self.pins.items()}
        self.policy = root/'ci-policy.json'
        self.policy.write_text(json.dumps(self.rules))
        self.policy_digest = gate.checksum(self.policy)

    def verify_runtime_fixture(self, data):
        self.profile.write_text(json.dumps(data))
        gate.verify(self.stage, self.manifest, self.digest, self.checks,
                    policy_file=self.policy, policy_sha256=self.policy_digest,
                    pair_file=self.profile, pair_sha256=gate.checksum(self.profile))

    def write(self, name, obj):
        (self.stage/name).write_text(json.dumps(obj))

    def verify(self):
        gate.verify(self.stage, self.manifest, self.digest, self.checks,
                    policy_file=self.policy, policy_sha256=self.policy_digest,
                    pair_file=self.profile, pair_sha256=self.profile_digest)

    def test_runtime_profile_rejects_mismatched_reviewed_fields(self):
        for field in ('engine_sha256','replay_sha256','joined_sha256','meter_sha256',
                      'compiler_sha256','relay_sha256','backend_commit'):
            changed = dict(self.runtime['builds'], **{field: 'a'*len(self.runtime['builds'][field])})
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'Runtime pair'):
                self.verify_runtime_fixture(dict(self.runtime, builds=changed))

    def test_runtime_schema_clock_network_and_types(self):
        for patch in [{'schema':'future'}, {'network':'testnet-12'}, {'extra':True}, {'reviewed_at':True},
                      {'expires_at':int(time.time())}, {'expires_at':2**63}, {'reviewed_at':0},
                      {'reviewed_at':int(time.time())+600}, {'builds':None}]:
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, 'Runtime pair'):
                self.verify_runtime_fixture(dict(self.runtime, **patch))
        for change in [{'node_version':'unknown'}, {'node_version':'1.0.0?secret'}, {'rpc_api_version':True},
                       {'rpc_api_revision':65536}, {'rpc_api_revision':-1}, {'unknown':True}]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'Runtime pair'):
                self.verify_runtime_fixture(dict(self.runtime, builds=dict(self.runtime['builds'], **change)))
        for field in self.runtime['builds']:
            fields = self.runtime['builds'].copy()
            del fields[field]
            with self.subTest(missing=field), self.assertRaisesRegex(ValueError, 'Runtime pair'):
                self.verify_runtime_fixture(dict(self.runtime, builds=fields))

    def test_runtime_review_must_be_separate_current_and_bounded(self):
        for path, digest in [(self.profile,None), (Path('relative'),self.profile_digest),
                             (self.profile,'0'*64), (self.profile,'e'*64)]:
            with self.assertRaisesRegex(ValueError, 'Runtime pair'):
                gate.verify(self.stage, self.manifest, self.digest, self.checks,
                            policy_file=self.policy, policy_sha256=self.policy_digest,
                            pair_file=path, pair_sha256=digest)
        raw = self.profile.read_bytes()
        self.profile.write_bytes(raw + b'\n')
        with self.assertRaisesRegex(ValueError, 'Runtime pair file changed'):
            self.verify()
        for bad in [raw + b' '*4096, b'{"network":"mainnet",'+raw[1:],
                    raw.replace(b'"builds": {', b'"builds": {"node_version":"0.0.1-fixture",')]:
            self.profile.write_bytes(bad)
            with self.assertRaises(ValueError):
                gate.verify(self.stage, self.manifest, self.digest, self.checks,
                            policy_file=self.policy, policy_sha256=self.policy_digest,
                            pair_file=self.profile, pair_sha256=gate.checksum(self.profile))
        self.profile.unlink()
        with self.assertRaisesRegex(ValueError, 'Runtime pair'):
            self.verify()
        self.profile.write_bytes(raw)
        self.profile.rename(self.stage/'bin'/'review.json')
        record = gate.release(self.stage, self.pins)
        with self.assertRaisesRegex(ValueError, 'separate absolute'):
            gate.verify_runtime(self.stage, record, self.stage/'bin'/'review.json', self.profile_digest)

    def test_runtime_cli_requires_both_independent_inputs(self):
        ci_file = self.stage.parent/'checks.json'
        ci_file.write_text(json.dumps(self.checks))
        command = [sys.executable, '-B', str(self.verifier), str(self.stage),
                   'verify', str(self.manifest), self.digest, str(ci_file)]
        for file_set, digest_set in ((False,False),(False,True),(True,False),(True,True)):
            env = dict(COVEX_CI_POLICY_FILE=str(self.policy), COVEX_CI_POLICY_SHA256=self.policy_digest)
            if file_set:
                env['COVEX_RUNTIME_PAIR_FILE'] = str(self.profile)
            if digest_set:
                env['COVEX_RUNTIME_PAIR_SHA256'] = self.profile_digest
            result = subprocess.run(command, env=env, text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0 if file_set and digest_set else 1, result.stderr)
            if result.returncode:
                self.assertIn('Runtime pair', result.stderr)
                self.assertNotIn(self.profile_digest, result.stderr)
                self.assertNotIn(str(self.profile), result.stderr)

    def test_cli_requires_reviewed_policy_file_and_digest(self):
        ci_file = self.stage.parent/'checks.json'
        ci_file.write_text(json.dumps(self.checks))
        command = [sys.executable, '-B', str(self.verifier), str(self.stage),
                   'verify', str(self.manifest), self.digest, str(ci_file)]
        for extra in ({}, {'COVEX_CI_POLICY_FILE':str(self.policy)}, {'COVEX_CI_POLICY_SHA256':self.policy_digest}):
            env = dict(COVEX_RUNTIME_PAIR_FILE=str(self.profile), COVEX_RUNTIME_PAIR_SHA256=self.profile_digest, **extra)
            result = subprocess.run(command, env=env, text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertIn('CI policy', result.stderr)
            self.assertNotIn(self.policy_digest, result.stderr)
            self.assertNotIn(str(self.policy), result.stderr)

    def test_archive_survives_a_software_only_upgrade(self):
        for name in ('covenant-src/manifest.json', 'covenant-spec/example.json'):
            member = self.stage/'site'/name
            raw = member.read_bytes()
            member.unlink()
            with self.assertRaisesRegex(ValueError, 'Contract archive'):
                gate.release(self.stage, self.pins)
            member.write_bytes(raw+b' ')
            with self.assertRaisesRegex(ValueError, 'Contract archive'):
                gate.release(self.stage, self.pins)
            member.write_bytes(raw)
        (self.stage/'site/covenant-src/private.sil').write_bytes(b'unreviewed')
        with self.assertRaisesRegex(ValueError, 'Contract archive'):
            gate.release(self.stage, self.pins)

    def test_archive_refuses_missing_ambiguous_or_malformed_pins(self):
        raw = self.archive.read_bytes()
        for value in (b'', raw+raw, raw.replace(b'/v/',b'/../'), raw.replace(b'  ',b' ')):
            self.archive.write_bytes(value)
            with self.assertRaisesRegex(ValueError, 'Contract archive'):
                gate.release(self.stage, self.pins)

    def test_missing_bound_relay(self):
        (self.stage/'bin/covex-submit-tx').unlink(missing_ok=True)
        with self.assertRaisesRegex(ValueError, 'Missing executable covex-submit-tx'):
            gate.release(self.stage, self.pins)

    def test_joined_requires_a_staged_executable(self):
        self.check_required_executable('toccata-joined')

    def test_joined_requires_a_new_review_even_with_a_valid_old_digest(self):
        builds = dict(self.runtime['builds'])
        builds.pop('joined_sha256', None)
        with self.assertRaisesRegex(ValueError, 'incomplete or unknown build fields'):
            self.verify_runtime_fixture(dict(self.runtime, builds=builds))

    def test_meter_requires_nonempty_executable_in_inventory(self):
        self.check_required_executable('toccata-meter')

    def check_required_executable(self, name):
        path = self.stage/'bin'/name
        for fault in ('non_executable', 'empty', 'absent'):
            if fault == 'non_executable':
                path.chmod(0o400)
            elif fault == 'empty':
                path.chmod(0o700)
                path.write_bytes(b'')
            else:
                path.unlink()
            with self.subTest(fault=fault), self.assertRaisesRegex(ValueError, 'Missing executable '+name):
                gate.release(self.stage, self.pins)

    def test_meter_requires_a_new_review_even_with_a_valid_old_digest(self):
        builds = dict(self.runtime['builds'])
        builds.pop('meter_sha256', None)
        with self.assertRaisesRegex(ValueError, 'incomplete or unknown build fields'):
            self.verify_runtime_fixture(dict(self.runtime, builds=builds))

    def test_meter_replacement_invalidates_manifest_and_independent_review(self):
        self.check_replaced_binary('toccata-meter')

    def test_joined_replacement_invalidates_manifest_and_independent_review(self):
        self.check_replaced_binary('toccata-joined')

    def check_replaced_binary(self, name):
        self.verify()
        path = self.stage/'bin'/name
        original = path.read_bytes()
        path.chmod(0o700)
        path.write_bytes(b'x' * len(original))
        with self.assertRaisesRegex(ValueError, 'Staged bytes differ'):
            self.verify()
        # A new inventory cannot authorize changed bytes against an old profile.
        current = gate.release(self.stage, self.pins)
        with self.assertRaisesRegex(ValueError, 'digest mismatch for '+name):
            gate.verify_runtime(self.stage, current, self.profile, self.profile_digest)
        path.write_bytes(original)
        self.verify()

    def test_missing_runtime_review(self):
        with self.assertRaisesRegex(ValueError, 'Runtime pair'):
            gate.verify(self.stage, self.manifest, self.digest, self.checks)

    def test_complete_record(self):
        self.verify()

    def test_duplicate_manifest_key_with_matching_digest(self):
        raw = self.manifest.read_text()
        self.manifest.write_text('{"version":99,'+raw[1:])
        self.digest = gate.checksum(self.manifest)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.verify()

    def test_roadmap_missing_release_assets(self):
        site = self.stage/'site'
        for asset in ('roadmap/index.html', 'sitemap.xml', 'og/card.png', 'assets/roadmap-data.js',
                      'assets/Roadmap-new.js', 'assets/Roadmap-new.css'):
            path = site/asset
            data = path.read_bytes()
            path.unlink()
            with self.subTest(asset=asset), self.assertRaisesRegex(ValueError, 'Roadmap'):
                gate.release(self.stage, self.pins)
            path.write_bytes(data)

    def test_roadmap_stale_metadata_or_mixed_generation(self):
        site = self.stage/'site'
        path = site/'roadmap/index.html'
        data = path.read_text()
        (site/'assets/Roadmap-old.js').write_text('import "./roadmap-data.js"')
        (site/'assets/index-old.js').write_text((site/'assets/index-new.js').read_text())
        for wrong in ('index-new.js','Roadmap-new.js','index, follow','Roadmap, Covex',
                      'og:url','twitter:image','canonical'):
            path.write_text(data.replace(wrong, wrong.replace('new','old') if 'new' in wrong else 'wrong'))
            with self.subTest(wrong=wrong), self.assertRaisesRegex(ValueError, 'Roadmap'):
                gate.release(self.stage, self.pins)
        path.write_text(data)
        (site/'sitemap.xml').write_text('<urlset/>')
        with self.assertRaisesRegex(ValueError, 'Roadmap'):
            gate.release(self.stage, self.pins)

    def test_dirty_and_preview(self):
        for change in ({'dirty':True},{'release':False},{'protocol_version':True},{'wallet_commit':'4'*40}):
            self.write('site/build-info.json', dict(self.pair, **change))
            with self.subTest(change=change), self.assertRaises(ValueError):
                gate.release(self.stage, self.pins)

    def test_stale_worker(self):
        (self.stage/'wallet/sw.js').write_bytes(b'old cache')
        with self.assertRaisesRegex(ValueError, 'Stale worker'):
            self.verify()

    def test_historical_only_cannot_replace_the_active_download(self):
        for folder in ('recovery','site/tools'):
            (self.stage/folder/self.current).unlink()
        self.sidecar.unlink()
        with self.assertRaisesRegex(ValueError, 'Recovery archive'):
            gate.release(self.stage,self.pins)

    def test_matching_substitutes_in_both_locations_are_refused(self):
        for name in (self.current,self.previous,'covex-recovery-20261226.zip',
                     'covex-recovery-20261227.zip','covex-recovery-20990101.zip'):
            paths = [self.stage/folder/name for folder in ('recovery','site/tools')]
            prior = paths[0].read_bytes() if paths[0].exists() else None
            for path in paths:
                path.write_bytes(b'wrong but matching')
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Recovery archive'):
                gate.release(self.stage,self.pins)
            for path in paths:
                if prior is None:
                    path.unlink()
                else:
                    path.write_bytes(prior)

    def test_current_checksum_required_and_exact(self):
        raw = self.sidecar.read_bytes()
        self.sidecar.unlink()
        with self.assertRaisesRegex(ValueError, 'Recovery archive'):
            gate.release(self.stage,self.pins)
        for damaged in (raw+raw, raw.replace(self.current.encode(),self.previous.encode()), b''):
            self.sidecar.write_bytes(damaged)
            with self.subTest(value=damaged), self.assertRaisesRegex(ValueError, 'Recovery archive'):
                gate.release(self.stage,self.pins)

    def test_retained_old_download_may_omit_its_checksum_but_cannot_mislabel_it(self):
        self.verify()
        extra = self.stage/'site/tools'/(self.previous+'.sha256')
        extra.write_bytes(self.sidecar.read_bytes())
        with self.assertRaisesRegex(ValueError, 'Recovery archive'):
            gate.release(self.stage,self.pins)
        extra.write_text(self.kits.read_text().splitlines(keepends=True)[0])
        gate.release(self.stage,self.pins)

    def test_disjoint_earlier_release_uses_its_own_download_pins(self):
        # A separate previous checkout and its reviewed assets retain their
        # own current name. No option on the candidate can select an older kit.
        old = self.stage.parent/'previous'
        shutil.copytree(self.stage,old)
        for folder in ('recovery','site/tools'):
            (old/folder/self.current).unlink()
        (old/'site/tools'/(self.current+'.sha256')).unlink()
        first = self.kits.read_text().splitlines(keepends=True)[0]
        (old/'site/tools'/(self.previous+'.sha256')).write_text(first)
        old_pins = old.parent/'previous.sha256'
        old_pins.write_text(first)
        with patch.object(gate,'RECOVERY',old_pins):
            gate.release(old,self.pins)
        with self.assertRaisesRegex(ValueError, 'Recovery archive'):
            gate.release(old,self.pins)
        self.verify()

    def test_kit_registry_refuses_missing_duplicate_or_ambiguous_names(self):
        raw = self.kits.read_bytes()
        for value in (b'', raw+raw, raw.replace(b'20261221',b'../prior'),
                      raw.replace(b'  ',b' '), raw.replace(b'.zip',b'.json')):
            self.kits.write_bytes(value)
            with self.assertRaisesRegex(ValueError, 'Recovery archive'):
                gate.release(self.stage,self.pins)

    def test_recovery_mismatch(self):
        (self.stage/'recovery/covex-recovery-20261221.zip').write_bytes(b'wrong kit')
        with self.assertRaisesRegex(ValueError, 'Recovery'):
            self.verify()

    def archive_pair(self):
        source = self.stage.parent/'archive'
        output = self.stage/'site'
        source.mkdir()
        for folder in ('covenant-spec', 'covenant-src'):
            (output/folder).rename(source/folder)
        return source, output

    def test_stage_reproduces_approved_archive_once(self):
        source, output = self.archive_pair()
        self.assertEqual(stage(source, output), 4)
        self.assertEqual(gate.release(self.stage, self.pins), gate.read(self.manifest))
        with self.assertRaisesRegex(ValueError, 'overwrite'):
            stage(source, output)

    def test_stage_rejects_modified_and_extra_members_before_install(self):
        source, output = self.archive_pair()
        extra = source/'covenant-spec/extra.json'
        extra.write_text('{}')
        with self.assertRaises(ValueError):
            stage(source, output)
        extra.unlink()
        (source/'covenant-src/manifest.json').write_text('{}')
        with self.assertRaises(ValueError):
            stage(source, output)
        self.assertFalse((output/'covenant-src').exists())
        self.assertFalse((output/'covenant-spec').exists())

    def test_stage_rejects_linked_members_even_if_bytes_match(self):
        source, output = self.archive_pair()
        directory = source/'covenant-src/v'
        target = self.stage.parent/'linked'
        directory.rename(target)
        directory.symlink_to(target, target_is_directory=True)
        with self.assertRaises(ValueError):
            stage(source, output)
        self.assertFalse((output/'covenant-spec').exists())

    def test_staging_rejects_ambiguous_pins(self):
        source, output = self.archive_pair()
        valid = self.archive.read_text()
        for extra in (valid, '0'*64+'  covenant-src/v/'+'1'*64+'.sil',
                      '0'*64+'  covenant-src/../other.sil', '0'*64+'  private.key'):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                self.archive.write_text(valid+extra)
                gate.contract_files()
        self.assertFalse((output/'covenant-src').exists())

    def test_backend_identity_required_before_freezing_manifest(self):
        program = self.stage/'bin/covex-backend'
        program.chmod(0o700)
        original = program.read_bytes()
        for value in (b'unstamped', b'covex-backend-source[unknown]',
                      original.replace(b'1'*40, b'2'*40), original + original,
                      original + b'covex-backend-source[unknown]'):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'Backend revision'):
                program.write_bytes(value)
                gate.release(self.stage, self.pins)

    def test_mutated_binary_and_manifest(self):
        program = self.stage/'bin/covex-backend'
        program.chmod(0o700)
        program.write_bytes(program.read_bytes()+b'changed')
        with self.assertRaisesRegex(ValueError, 'Staged bytes'):
            self.verify()
        self.manifest.write_text(json.dumps(gate.release(self.stage, self.pins)))
        with self.assertRaisesRegex(ValueError, 'Manifest changed'):
            self.verify()

    def test_missing_failed_or_wrong_ci(self):
        checks = self.checks['Covex']['checks']
        name = 'Authoring and exchange'
        run = checks.pop(name)
        with self.assertRaisesRegex(ValueError, 'Missing required'):
            self.verify()
        for change in ({'sha':'f'*40},{'conclusion':'cancelled'},{'conclusion':'failure'},{'conclusion':'skipped'}):
            checks[name] = dict(run, **change)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'Unverified check'):
                self.verify()

    def test_removing_a_required_check_and_its_result_cannot_erase_the_obligation(self):
        for repo, head in self.pins.items():
            name = 'additional review'
            row = self.checks[repo]
            self.rules[repo]['required'] = [name]
            self.policy.write_text(json.dumps(self.rules))
            self.policy_digest = gate.checksum(self.policy)
            row['required'] = [name]
            row['checks'][name] = dict(sha=head, id=73, conclusion='success')
            self.verify()
            row['required'] = []
            row['checks'].pop(name)
            with self.subTest(repo=repo), self.assertRaisesRegex(ValueError, 'Missing required'):
                self.verify()
            self.rules[repo]['required'] = []

    def test_reviewed_requirements_cannot_be_substituted(self):
        self.verify()
        raw = self.policy.read_bytes()
        for value in (b'', raw+b' ', b'{}'):
            self.policy.write_bytes(value)
            with self.subTest(size=len(value)), self.assertRaisesRegex(ValueError, 'CI policy'):
                self.verify()
        self.policy.write_bytes(raw)
        for changes in (dict(head='b'*40), dict(required=['','']), dict(required=[1]),
                        dict(required=['x','x']), dict(required='unscoped')):
            with self.subTest(changes=changes):
                self.policy.write_text(json.dumps({**self.rules, 'Covex':dict(self.rules['Covex'], **changes)}))
                self.policy_digest = gate.checksum(self.policy)
                with self.assertRaisesRegex(ValueError, 'CI policy'):
                    self.verify()

    def test_repeated_result_cannot_cover_two_different_required_checks(self):
        check = self.checks['Covex']
        check['required'] = ['second workflow']
        check['checks']['second workflow'] = dict(check['checks']['Authoring and exchange'])
        self.rules['Covex']['required'] = ['second workflow']
        self.policy.write_text(json.dumps(self.rules))
        self.policy_digest = gate.checksum(self.policy)
        with self.assertRaisesRegex(ValueError, 'Unverified check'):
            self.verify()

    def test_new_required_check(self):
        self.checks['covex-recovery']['required'] = ['additional review']
        with self.assertRaisesRegex(ValueError, 'Missing required'):
            self.verify()

    def test_protection_or_review_incomplete(self):
        for field in ('reviews_satisfied','protected_checks_satisfied'):
            self.checks['Covex-Wallet'][field] = False
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'review pending'):
                self.verify()
            self.checks['Covex-Wallet'][field] = True

    def test_extra_file_or_unsafe_link(self):
        path = self.stage/'wallet/other'
        path.write_text('leftover')
        with self.assertRaisesRegex(ValueError, 'Staged bytes'):
            self.verify()
        path.unlink()
        path.symlink_to(self.manifest)
        with self.assertRaisesRegex(ValueError, 'Links'):
            self.verify()

    def test_duplicate_metadata(self):
        (self.stage/'wallet/build-info.json').write_text('{"release":false,"release":true}')
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.verify()



class RecoveryRegistryTests(unittest.TestCase):
    def test_inventory_order_matches_browser_and_immutable_checksums(self):
        frontend = Path(gate.__file__).resolve().parents[1]/'frontend'
        # Read the declarative selector without evaluating application code.
        source = (frontend/'src/lib/recoveryReleases.js').read_text()
        declaration = re.findall(r"^export const recoveryReleases = Object\.freeze\(\[(.*)\]\);$",source,re.M)
        self.assertEqual(len(declaration),1)
        releases = ast.literal_eval('['+declaration[0]+']')
        self.assertIn('export const currentKit = recoveryReleases.at(-1);',source)
        self.assertIn("export const recoveryArchive = 'covex-recovery-' + currentKit + '.zip';",source)
        self.assertEqual(len(releases),len(set(releases)))
        pins = gate.recovery_archives()
        self.assertEqual(list(pins),['covex-recovery-'+version+'.zip' for version in releases])
        for version,name in zip(releases,pins):
            first = (frontend/'tools/checksums'/(version+'.sha256')).read_text().splitlines()[0]
            self.assertEqual(first,pins[name]+'  '+name)


    def test_published_inventory_rejects_a_previous_verified_digest_under_the_active_name(self):
        pins = gate.recovery_archives()
        previous, current = list(pins)[-2:]

        def paired(name, checksum):
            sidecar = (checksum+'  '+name+'\n').encode('ascii')
            return {'site/tools/'+name: checksum, 'recovery/'+name: checksum,
                    'site/tools/'+name+'.sha256': hashlib.sha256(sidecar).hexdigest()}

        earlier = paired(previous,pins[previous])
        exact = paired(current,pins[current])
        gate.check_recovery(exact)
        gate.check_recovery({**earlier, **exact})
        for older in list(pins)[:-1]:
            with self.subTest(older=older), self.assertRaisesRegex(ValueError,'Recovery archive'):
                gate.check_recovery({**earlier, **paired(current,pins[older])})


if __name__ == '__main__':
    unittest.main()
