"""Check isolated indexed evidence and reject contradictory API captures."""
import argparse
from pathlib import Path
import unittest
from unittest.mock import patch

import api_more
import api_more_indexed as api
import api_outcomes
from api_more_test import BUILD, FRONTEND, HEALTH, visitor, change
from audit import inspect_packet
from check import ROOT, encode, minimum, pinned, source_file
from routes import assess

PACKET = None


def anonymous():
    return {
        'GET /events': dict(address=None, returned=2, next_before_id='3',
                            events=[dict(id=4,event_type='created'),dict(id=3,event_type='updated')]),
        'GET /explore/events': dict(success=True, coin_rule='covenant-id', events=[
            dict(tx_id='8'*64+':7', outpoint_index=7, page='html', amount_sompi=650_012_345)]),
        'GET /covenants': dict(total=1, offset=0, covenants=[dict(
            tx_id='8'*64+':7', block_daa_score=500_008_811, network='mainnet', interactive=True,
            amount_sompi_at_deploy='650012345', funding_state='unverified', current_balance_kas=None)]),
    }


class Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = api.contracts()

    def test_isolated_coverage_and_bindings(self):
        self.assertTrue(self.rules.keys() <= minimum().keys())
        self.assertFalse(self.rules.keys() & (api_outcomes.contracts().keys() | api_more.contracts().keys()))
        self.assertIn('#[cfg(test)]\nmod api_probe;', (api.SOURCE/'main.rs').read_text())
        self.assertIn('mod indexed;', (api.SOURCE/'api_probe.rs').read_text())
        for key, rule in self.rules.items():
            with self.subTest(key=key):
                self.assertEqual(source_file(rule['router']),ROOT/'backend/src/main.rs')
                self.assertIn(rule['entry'], source_file(rule['implementation']).read_text())
                self.assertEqual(source_file(rule['observer']),api.OBSERVER.resolve())
                self.assertEqual(rule['liveMode'],'read-only')
                self.assertRegex(rule['migrations'],'^[a-f0-9]{64}$')
                for dependency in rule['sources']:
                    source_file(dependency)
                specs = rule['cases']
                for case in ('positive','negative'):
                    self.assertEqual(source_file(specs[case]['test']),api.PROBE)
                self.assertEqual(source_file(specs['live']['test']),api.OBSERVER.resolve())
                self.assertNotEqual(encode(specs['positive']['expected']), encode(specs['negative']['expected']))

    def test_only_accepted_cluster_context_can_start_processes(self):
        for uid, network, environment, reason in [
            (0, ['lo'], {}, 'unprivileged'),
            (1000, ['lo','eth0'], {}, 'loopback'),
            (1000, ['lo'], {'DATABASE_URL':'unexpected'}, 'inherited database'),
            (1000, ['lo'], {'PGHOST':'unexpected'}, 'inherited database'),
            (1000, ['lo'], {'SQLX_DATABASE_URL':'unexpected'}, 'inherited database'),
        ]:
            with self.subTest(reason=reason), \
                    patch.object(api.socket,'if_nameindex',return_value=list(enumerate(network))), \
                    patch.object(api.os,'geteuid',return_value=uid), \
                    patch.dict(api.os.environ,environment,clear=True), \
                    patch.object(api.subprocess,'run') as command, \
                    patch.object(api.subprocess,'check_output') as execute:
                with self.assertRaisesRegex(ValueError,reason):
                    api.observe(None)
                command.assert_not_called()
                execute.assert_not_called()

    def test_never_accept_an_ignored_or_unexecuted_test(self):
        log = ('test '+api.TEST+' ... COVEX_INDEXED {"result":1}\nok\n\n'
               'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;\n')
        self.assertEqual(api.parse(log), {'result':1})
        for malformed in ('', log+log, log.replace('0 ignored','1 ignored'),
                          log.replace('1 passed','0 passed'), log.replace(api.TEST,'other'),
                          log.replace('{"result":1}', '{}'),
                          log.replace('{"result":1}', '{"result":1,"result":2}')):
            with self.subTest(log=malformed), self.assertRaises(ValueError):
                api.parse(malformed)

    def test_public_read_requires_verified_build_and_valid_scope(self):
        self.assertEqual(api.PUBLIC,anonymous().keys())
        for action, doc in anonymous().items():
            page = '/api'+action.split(' ',1)[1]
            capture = dict(method='GET',path=page,status=200,body=doc)
            with self.subTest(action=action):
                observed = api.live_observation(action,BUILD,HEALTH,capture)
                self.assertEqual(observed,self.rules['api:'+action]['cases']['live']['expected'])
                with self.assertRaises(ValueError):
                    api.live_observation(action, 'ca'*20, HEALTH, capture)
                for key, value in [('method','POST'), ('path',page+'?address=example'),('status',503),('body',{})]:
                    with self.assertRaises(ValueError):
                        api.live_observation(action, BUILD, HEALTH, dict(capture,**{key:value}))

    def test_stale_private_or_incomplete_captures_are_rejected(self):
        docs = anonymous()
        for action, path, value in [
            ('/covenants', ('covenants',0,'network'), 'testnet-12'),
            ('/covenants', ('covenants',0,'current_balance_kas'), 0),
            ('/covenants', ('covenants',0,'block_daa_score'), 474_165_564),
            ('/covenants', ('covenants',0,'amount_sompi_at_deploy'), 650012345),
            ('/covenants', ('covenants',), []),
            ('/events', ('address',), 'private'),
            ('/events', ('events',1,'id'), 4),
            ('/events', ('next_before_id',), '4'),
            ('/events', ('returned',), 1),
            ('/explore/events', ('coin_rule',), 'deploy-coin'),
            ('/explore/events', ('events',0,'amount_sompi'), 0),
            ('/explore/events', ('events',0,'outpoint_index'), -1),
        ]:
            key = 'GET '+action
            invalid = change(docs[key],path,value)
            with self.subTest(action=action,path=path), self.assertRaises(ValueError):
                api.public_document(key,invalid)

    def test_no_protected_operation_or_wallet_in_visitor_traces(self):
        for key, policy in self.rules.items():
            action = key[4:]
            if action in api.PUBLIC:
                continue
            expected = policy['cases']['live']['expected']
            page = expected['page']
            trace = visitor(page)
            observed = api.live_observation(action, BUILD, HEALTH, trace, FRONTEND)
            self.assertEqual(observed, expected)
            with self.assertRaises(ValueError):
                api.live_observation(action, BUILD, HEALTH, dict(trace,walletRequests=1), FRONTEND)
            path = '/'.join('a' if part.startswith(':') else part for part in action.split(' ',1)[1].split('/'))
            for route in [path,'/api'+path]:
                invalid = visitor(page)
                invalid['requests'].append(dict(method='GET',path=route))
                with self.subTest(key=key,route=route), self.assertRaisesRegex(ValueError, 'attempted'):
                    api.live_observation(action, BUILD, HEALTH, invalid, FRONTEND)


class Packet(unittest.TestCase):
    def test_receipts_and_mutations(self):
        folder, pin = PACKET
        scope = pinned(folder/'scope.json', pin)
        contracts = api.contracts()
        group, index, receipts = inspect_packet(folder,pin,scope['artifact'],minimum(),dict(indexed=contracts))
        self.assertEqual(group, 'indexed')
        self.assertEqual(index.keys(), contracts.keys())
        self.assertEqual(len(receipts), len(contracts)*2)
        raw = pinned(folder/'observations.json',scope['observations'])
        assess(raw, contracts)
        for key in raw:
            for case, other in [('positive','negative'),('negative','positive')]:
                changed = change(raw,(key,case),raw[key][other])
                with self.subTest(key=key,case=case), self.assertRaisesRegex(ValueError,'unmatched'):
                    assess(changed,contracts)
        for action, case, path, replacement in [
            ('POST /auth-session','negative',('exhausted','tier'),'FREE'),
            ('POST /auth-session','negative',('failed','tier_status'),'free'),
            ('POST /auth-session/consume','negative',('race','successes'),2),
            ('POST /auth-session/consume','negative',('race','inactive'),True),
            ('POST /auth-session/consume','negative',('race','absent'),True),
            ('POST /auth-session/consume','negative',('failed','http'),200),
            ('POST /auth-session/consume','negative',('failed','status'),'unknown'),
            ('POST /auth-session/consume','negative',('failed','consumed'),True),
            ('POST /auth-session/consume','negative',('used',),9),
            ('GET /paid-status','negative',('failed','status'),'free'),
            ('GET /paid-status','positive',('no_account','highest_tier'),None),
            ('GET /deploy-capacity','positive',('deployments_remaining',),5),
            ('GET /platform/storage','positive',('free_account','quota_bytes'),5_000_000),
            ('GET /tier-payments/:tx_id','negative',('marker','status'),'confirmed'),
            ('GET /tier-intents/:id','positive',('amount_sompi_exact',),'325012344'),
            ('GET /tier-intents/:id','positive',('amount_kas',),'3.25'),
            ('GET /address/:addr/claimed','negative',('covenants',0,'spent'),False),
            ('GET /covenants/:covenant_id','negative',('retired','spendable'),True),
            ('GET /explore/events','positive',('events',0,'outpoint_index'),0),
            ('GET /events','positive',('latest','next_before_id'),'1'),
            ('GET /og-card/:covenant_id','positive',('width',),0),
        ]:
            changed = change(raw,('api:'+action,case,*path),replacement)
            with self.subTest(action=action,path=path), self.assertRaisesRegex(ValueError,'unmatched'):
                assess(changed,contracts)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--packet', nargs=2, metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    tests = unittest.defaultTestLoader.loadTestsFromTestCase(Contracts)
    if args.packet:
        PACKET = Path(args.packet[0]), args.packet[1]
        tests.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(Packet))
    else:
        print('No offline receipt packet supplied. Testing the validators only.')
    raise SystemExit(0 if unittest.TextTestRunner(verbosity=2).run(tests).wasSuccessful() else 1)
