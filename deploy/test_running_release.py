"""Offline challenge of the paired operator comparison. No network or service manager."""
from copy import deepcopy
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import release_set as gate
import test_release_set as fixtures


class RunningReleaseTests(unittest.TestCase):
    def setUp(self):
        f = fixtures.ReleaseTests()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.release = gate.read(f.manifest)
        self.pair = f.runtime
        self.site = f.stage/'site'
        self.wallet = f.stage/'wallet'
        self.exe = f.stage/'bin/covex-backend'
        self.node = dict(connected=True, stalled=False, chain_ready=True, submit_ready=True,
                         tip_daa=50000, scanned_daa=49990, behind_daa=10, last_ok_age_secs=1,
                         tip_unchanged_secs=1, scanned_unchanged_secs=1, last_error='', stall_reason='',
                         submit_policy='covex.chain-observation.v1')
        self.measured = dict(schema=f.runtime['schema'], observed=deepcopy(f.runtime['builds']),
                             observed_at=int(time.time()), expires_at=f.runtime['expires_at'],
                             reason='matched', matched=True)
        self.status = dict(status='ok', git_commit_full=f.pins['Covex'], network='mainnet',
                           runtime_pair=self.measured, submit_ready=True, node_connected=True,
                           node_sync={'mainnet': self.node})

    def compare(self):
        gate.compare_running(self.release, self.pair, self.site, self.wallet, self.exe, self.status)

    def test_paired_sites_and_active_executable(self):
        self.compare()
        for path in (self.site/'roadmap/index.html', self.site/'release.json', self.wallet/'sw.js',
                     self.wallet/'app.js', self.wallet/'build-info.json', self.exe):
            with self.subTest(path=path):
                data = path.read_bytes()
                mode = path.stat().st_mode
                path.chmod(0o600)
                path.write_bytes(data+b'changed')
                path.chmod(mode)
                with self.assertRaises(ValueError):
                    self.compare()
                path.chmod(0o600)
                path.write_bytes(data)
                path.chmod(mode)
        self.compare()

    def test_unreviewed_routes_and_links_are_not_inert(self):
        extra = self.site/'extra.js'
        extra.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.compare()
        extra.unlink()
        extra.symlink_to(self.wallet/'app.js')
        with self.assertRaises(ValueError):
            self.compare()

    def test_status_is_current_and_matches_every_reviewed_build(self):
        self.compare()
        for target, key, wrong in (
            (self.status, 'network', 'other'), (self.status, 'git_commit_full', 'e'*40),
            (self.status, 'submit_ready', 1), (self.status, 'node_connected', False),
            (self.node, 'stalled', True), (self.node, 'chain_ready', False),
            (self.node, 'submit_ready', False), (self.node, 'submit_policy', None),
            (self.measured, 'matched', 1), (self.measured, 'reason', 'expired'),
            (self.measured, 'expires_at', int(time.time()) - 10),
            (self.measured, 'observed_at', int(time.time()) + 40),
            (self.measured, 'observed_at', int(time.time()) - 90),
            (self.measured['observed'], 'rpc_api_revision', 3.0),
            (self.measured['observed'], 'relay_sha256', 'e'*64),
            (self.measured['observed'], 'joined_sha256', 'e'*64),
            (self.measured['observed'], 'node_version', '0.1.1-other'),
        ):
            with self.subTest(key=key, wrong=wrong), patch.dict(target, {key: wrong}):
                with self.assertRaises(ValueError):
                    self.compare()
        self.compare()

    def test_matching_unpinned_or_stale_joined_builds_cannot_authorize_handoff(self):
        self.compare()
        for value in (None, '', '0'*64, 'e'*64):
            builds = dict(self.pair['builds'])
            if value is None:
                builds.pop('joined_sha256', None)
            else:
                builds['joined_sha256'] = value
            with self.subTest(value=value), patch.dict(self.pair, builds=builds), \
                    patch.dict(self.measured, observed=deepcopy(builds)):
                with self.assertRaisesRegex(ValueError, 'Runtime pair'):
                    self.compare()
        self.compare()

    def test_reported_match_still_needs_joined_bytes_in_the_reviewed_inventory(self):
        files = self.release['files'].copy()
        del files['bin/toccata-joined']
        with patch.dict(self.release, files=files), self.assertRaisesRegex(ValueError, 'digest mismatch'):
            self.compare()
        self.compare()

    def test_ready_flags_do_not_override_stale_or_conflicting_fields(self):
        for changes in [
            dict(last_ok_age_secs=180), dict(tip_unchanged_secs=601),
            dict(scanned_daa=46000, behind_daa=4000, scanned_unchanged_secs=301),
            dict(scanned_daa=29999, behind_daa=20001), dict(tip_daa=0), dict(scanned_daa=False),
            dict(behind_daa=11), dict(behind_daa=10.0), dict(tip_unchanged_secs=-1),
            dict(last_error='connection lost'), dict(stall_reason='indexer_frozen'),
        ]:
            with self.subTest(changes=changes), patch.dict(self.node, changes):
                with self.assertRaises(ValueError):
                    self.compare()
        with patch.dict(self.node, scanned_daa=30000, behind_daa=20000, scanned_unchanged_secs=300,
                        last_ok_age_secs=179, tip_unchanged_secs=600):
            self.compare()

    def test_in_place_edit_after_first_read_stops_host_comparison(self):
        import check_running_release as host
        original = gate.inventory
        def during(root):
            files = original(root)
            if root == self.wallet:
                (self.site/'index.html').write_bytes(b'changed after the index read')
            return files
        with patch.object(host, 'service', return_value=(32, self.exe)), patch.object(host, 'status', return_value=self.status):
            with patch.object(gate, 'inventory', side_effect=during), self.assertRaises(ValueError):
                host.observe(self.release, self.pair, self.site, self.wallet)

    def test_elapsed_scan_time_counts_towards_node_freshness(self):
        import check_running_release as host
        with patch.object(host, 'service', return_value=(32, self.exe)), patch.object(host, 'status', return_value=self.status):
            with patch.dict(self.node, last_ok_age_secs=179), patch.object(host.time, 'monotonic', side_effect=[100, 102]):
                with self.assertRaises(ValueError):
                    host.observe(self.release, self.pair, self.site, self.wallet)

    def test_switched_site_or_restarted_service_invalidates_observation(self):
        import check_running_release as host
        with tempfile.TemporaryDirectory() as d:
            pointer = Path(d)/'site'
            pointer.symlink_to(self.site)
            def change():
                pointer.unlink()
                pointer.symlink_to(self.wallet)
                return self.status
            with patch.object(host, 'service', return_value=(23, self.exe)), patch.object(host, 'status', side_effect=change):
                with self.assertRaises(ValueError):
                    host.observe(self.release, self.pair, pointer, self.wallet)
            with patch.object(host, 'service', side_effect=[(23, self.exe), (24, self.exe)]), patch.object(host, 'status', return_value=self.status):
                with self.assertRaises(ValueError):
                    host.observe(self.release, self.pair, self.site, self.wallet)

    def test_healthy_active_pair_and_the_old_unlinked_image(self):
        import check_running_release as host
        with tempfile.TemporaryDirectory() as d:
            active = Path(d)/'active'
            active.symlink_to(self.exe)
            with patch.object(host, 'service', return_value=(32, active)), patch.object(host, 'status', return_value=self.status):
                result = host.observe(self.release, self.pair, self.site, self.wallet)
                self.assertEqual(result['backend_pid'], 32)
                self.assertEqual(result['source'], self.release['source'])
                active.unlink()
                wrong = Path(d)/'older'
                wrong.write_bytes(b'old process')
                active.symlink_to(wrong)
                with self.assertRaises(ValueError):
                    host.observe(self.release, self.pair, self.site, self.wallet)

    def test_redirect_is_never_followed(self):
        import check_running_release as host
        with patch.object(host.http.client, 'HTTPConnection') as client:
            response = client.return_value.getresponse.return_value
            response.status = 307
            with self.assertRaises(ValueError):
                host.status()
            client.assert_called_once_with('127.0.0.1', 3006, timeout=8)
            client.return_value.request.assert_called_once_with('GET', '/status', headers={'Accept':'application/json'})
            response.read.assert_not_called()
            client.return_value.close.assert_called_once()

    def test_timer_and_service_must_both_be_idle(self):
        import check_running_release as host
        properties = {
            'covex-autodeploy.timer': {'ActiveState':'inactive', 'UnitFileState':'disabled'},
            'covex-autodeploy.service': {'ActiveState':'inactive'},
            'covex-backend.service': {'MainPID':'431', 'ActiveState':'active'},
        }
        def lookup(unit, prop):
            return properties[unit][prop]
        with patch.object(host, 'property_value', side_effect=lookup):
            self.assertEqual(host.service(), (431, Path('/proc/431/exe')))
            for unit, key, wrong in (
                ('covex-autodeploy.timer', 'UnitFileState', 'enabled'),
                ('covex-autodeploy.timer', 'ActiveState', 'active'),
                ('covex-autodeploy.service', 'ActiveState', 'activating'),
                ('covex-backend.service', 'MainPID', '0'),
                ('covex-backend.service', 'ActiveState', 'inactive'),
            ):
                with self.subTest(unit=unit,key=key), patch.dict(properties[unit], {key:wrong}):
                    with self.assertRaises(ValueError):
                        host.service()


if __name__ == '__main__':
    unittest.main()
