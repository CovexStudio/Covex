"""Challenge offline evidence and the separate visitor boundary. No network I/O."""
import argparse
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch

import api_outcomes as api
from audit import inspect_packet
from check import ROOT, encode, minimum, pinned, source_file
from routes import assess

PACKET = None
BUILD = 'ac' * 20


def state():
    return dict(status='ok', network='mainnet', git_commit_full=BUILD, oracle_key_mode='removed',
                mainnet_ready=True, submit_ready=True)


def capture(path, body):
    return dict(method='GET', path='/api'+path, status=200, body=body)


class ContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.policies = api.contracts()

    def test_handler_bindings_and_boundaries(self):
        declared = minimum()
        self.assertEqual(len(self.policies), 35)
        self.assertLessEqual(self.policies.keys(), declared.keys())
        self.assertIn('#[cfg(test)]\nmod api_probe;', (api.SOURCE/'main.rs').read_text())
        for key, rule in self.policies.items():
            with self.subTest(key=key):
                self.assertIn(rule['entry'], source_file(rule['implementation']).read_text())
                self.assertEqual(source_file(rule['router']), ROOT / 'backend/src/main.rs')
                self.assertEqual(source_file(rule['observer']), api.OBSERVER.resolve())
                for dependency in rule['sources']:
                    source_file(dependency)
                specs = rule['cases']
                self.assertNotEqual(encode(specs['positive']['expected']), encode(specs['negative']['expected']))
                for case in ('positive', 'negative'):
                    self.assertEqual(source_file(specs[case]['test']), api.PROBE)
                self.assertEqual(source_file(specs['live']['test']), api.OBSERVER.resolve())
                self.assertEqual(rule['liveMode'], 'read-only')
                if key[4:] not in api.PUBLIC:
                    self.assertEqual(specs['live']['expected']['requests'], 0)

    def test_no_collection_on_shared_network(self):
        with patch.object(api.socket, 'if_nameindex', return_value=[(1, 'lo'),(2,'eth0')]), \
                patch.object(api.subprocess, 'check_output') as execute:
            with self.assertRaisesRegex(ValueError, 'loopback'):
                api.observe(None)
            execute.assert_not_called()

    def test_missing_duplicate_or_ignored_router_test_is_refused(self):
        valid = ('test '+api.TEST+' ... COVEX_API {"report":1}\nok\n\n'
                 'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;\n')
        self.assertEqual(api.parse(valid), {'report':1})
        for malformed in ('', valid+valid, valid.replace('0 ignored','1 ignored'),
                          valid.replace('1 passed','0 passed'), valid.replace(api.TEST,'other'),
                          valid.replace('{"report":1}', '{}'),
                          valid.replace('{"report":1}', '{"report":1,"report":2}')):
            with self.subTest(log=malformed), self.assertRaises(ValueError):
                api.parse(malformed)

    def test_public_plan_has_exact_units(self):
        response = capture('/tiers',api.prices(True))
        observed = api.live_observation('GET /tiers',BUILD,state(),response)
        self.assertEqual(observed, self.policies['api:GET /tiers']['cases']['live']['expected'])
        for key, value in [('price_sompi_exact','325000001'),('price_kas_exact','3.250000001'),
                           ('price_kas_exact','3.25e0'),('price_sompi_exact',None),
                           ('storage_bytes',25 * 1024 * 1024),('price_sompi',325000001),
                           ('price_kas',3.24),('price_kas',False),('price_sompi',True),
                           ('unavailable_reason','Offline')]:
            changed = deepcopy(response)
            changed['body']['tiers'][1][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                api.live_observation('GET /tiers',BUILD,state(),changed)

    def test_unavailable_document_is_not_a_free_price(self):
        response = capture('/tiers',api.prices(False))
        for tier in response['body']['tiers']:
            tier['unavailable_reason'] = 'Pricing unavailable'
        api.live_observation('GET /tiers', BUILD, state(), response)
        response['body']['tiers'][1]['price_kas_exact'] = '0'
        with self.assertRaisesRegex(ValueError, 'unavailable'):
            api.live_observation('GET /tiers', BUILD, state(), response)

    def test_only_reviewed_documents_have_public_read_evidence(self):
        catalog = self.policies['api:GET /covenant/catalog']['cases']
        rows = [dict(id=name, available=policy['available'], gated_reason='unavailable' if policy['reason'] else None)
                for case in ('positive','negative')
                for name,policy in catalog[case]['expected']['items'].items()]
        for path, body in [('/health',state()),('/protocol-limits',api.LIMITS),
                           ('/external-crosscheck',dict(third_party=True,enabled=False,verdict='disabled')),
                           ('/covenant/catalog',dict(network='mainnet',catalog=rows))]:
            with self.subTest(path=path):
                action = 'GET '+path
                actual = api.live_observation(action,BUILD,state(),capture(path,body))
                self.assertEqual(actual, self.policies['api:'+action]['cases']['live']['expected'])
                with self.assertRaises(ValueError):
                    api.live_observation(action, BUILD, state(), capture(path,{}))
                with self.assertRaises(ValueError):
                    api.live_observation(action, BUILD, state(), capture('/other',body))
        rows[-1]['available'] = True
        with self.assertRaisesRegex(ValueError, 'capability'):
            api.check_live_document('GET /covenant/catalog',dict(network='mainnet',catalog=rows),BUILD)
        with self.assertRaisesRegex(ValueError, 'public document'):
            api.check_live_document('GET /platform/studio/challenge', {}, BUILD)

    def test_wrong_version_write_or_private_attempt_blocks_the_capture(self):
        action = 'POST /platform/studio/projects/:cid/file/*path'
        release = dict(revision='a1'*20, asset='/assets/index-AB120.js', sha256='dd'*32)
        requests = [dict(method='GET',path='/studio'), dict(method='GET',path=release['asset'])]
        observed = dict(page='/studio',walletRequests=0,requests=requests,
                        document=dict(status=200, url='/studio', marker='#ide-picker-title', visible=True,
                                      release=release))
        with self.assertRaises(ValueError):
            api.live_observation(action, BUILD, state(),
                                 dict(page='/studio',walletRequests=0,requests=requests[:1]))
        self.assertEqual(api.live_observation(action, BUILD, state(), observed, release),
                         self.policies['api:'+action]['cases']['live']['expected'])
        with self.assertRaisesRegex(ValueError, 'backend identity'):
            api.live_observation(action, 'cf'*20, state(), observed, release)
        denied = [dict(observed, walletRequests=1),dict(observed, requests=[]),dict(observed,page='/about'),
                  dict(observed,requests=requests[:1])]
        for change in (dict(status=404),dict(visible=False),dict(marker='#other'),dict(url='/other'),
                       dict(release=dict(release,revision='ab'*20)),dict(release=dict(release,sha256='00'*32))):
            denied.append(dict(observed,document=dict(observed['document'],**change)))
        for method,path in [('POST','/studio'),('GET','/api/platform/studio/projects/example/file/site/app.js'),
                            ('GET','/api/%2e'),('GET','/api/../studio')]:
            denied.append(dict(observed,requests=observed['requests']+[dict(method=method,path=path)]))
        for item in denied:
            with self.subTest(capture=item), self.assertRaises(ValueError):
                api.live_observation(action, BUILD, state(), item, release)


class PacketTests(unittest.TestCase):
    def test_original_and_mutated_observations(self):
        folder, pin = PACKET
        scope = pinned(folder/'scope.json',pin)
        contracts = api.contracts()
        group, index, receipts = inspect_packet(folder,pin,scope['artifact'],minimum(),dict(api=contracts))
        self.assertEqual(group, 'api')
        self.assertEqual(index.keys(), contracts.keys())
        self.assertEqual(len(receipts), len(contracts)*2)
        raw = pinned(folder/'observations.json',scope['observations'])
        assess(raw, contracts)
        # Each operation requires both independent outcomes. Exercise a
        # substitution for every observed case, without regenerating the oracle.
        for key in raw:
            for case, replacement in [('negative','positive'),('positive','negative')]:
                changed = deepcopy(raw)
                changed[key][case] = changed[key][replacement]
                with self.subTest(key=key,case=case), self.assertRaisesRegex(ValueError, 'unmatched'):
                    assess(changed,contracts)
        for key, case, path, value in [
            ('GET /tiers','positive',('tiers',1,'price_sompi_exact'),'325000001'),
            ('GET /platform/studio/projects/:cid','positive',('data','index.html'),''),
            ('POST /platform/studio/projects/:cid/snapshot','negative',('damaged','versions'),4),
            ('GET /platform/studio/view/:view/:rev/*path','negative',('recreated','old'),200),
            ('POST /platform/studio/projects/:cid/file/*path','positive',('staged_save','committed','actual'),'BBBaaa'),
            ('POST /platform/studio/projects/:cid/file/*path','negative',('conflicts','mixed_tabs',0),200),
            ('POST /platform/studio/projects/:cid/file/*path','negative',('conflicts','failed_remove',2),False),
            ('POST /platform/studio/projects/:cid/file/*path','positive',('staged_save','recovery',5,'preview'),200),
            ('POST /platform/studio/projects/:cid/file/*path','positive',('staged_save','writers',1),200),
            ('POST /platform/studio/projects/:cid/rename','positive',('same_view',),False),
            ('POST /platform/studio/projects/:cid/rename','positive',('data','pages/notes.html'),''),
            ('POST /platform/studio/projects/:cid/rename','positive',('old_preview',),200),
            ('POST /platform/studio/projects/:cid/rename','positive',('old_file',),True),
            ('POST /platform/studio/projects/:cid/rename','negative',('occupied','status'),200),
            ('POST /platform/studio/projects/:cid/rename','negative',('repeat','body','error'),'none'),
            ('POST /platform/studio/projects/:cid/snapshot','positive',('same_view',),False),
            ('GET /site-history/:id/stats','positive',('deposited',),'0'),
            ('GET /platform/chat/:id/summary','negative',('failed','status'),200),
        ]:
            changed = deepcopy(raw)
            obj = changed['api:'+key][case]
            for part in path[:-1]:
                obj = obj[part]
            obj[path[-1]] = value
            with self.subTest(field=key), self.assertRaisesRegex(ValueError, 'unmatched'):
                assess(changed,contracts)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--packet', nargs=2, metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(ContractTests)
    if args.packet:
        PACKET = Path(args.packet[0]),args.packet[1]
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(PacketTests))
    else:
        print('Contract checks only. Packet mutation checks require --packet DIRECTORY SCOPE_SHA256.')
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
