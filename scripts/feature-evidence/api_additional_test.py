"""Independent failure, recovery and release-capture checks for the additional service probes.

Run without arguments for pure validation tests. Use --packet DIRECTORY SCOPE_SHA256
to verify the pinned observations collected from the real Axum handlers.
"""
import argparse
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import call, patch

import api_additional as api
import api_more_indexed
from audit import inspect_packet
from check import encode, minimum, pinned, source_file
from routes import assess

PACKET = None
BUILD = 'a7'*20
FRONTEND = dict(revision='bb'*20, asset='/assets/index-AB120.js', sha256='dd'*32)
HEALTH = dict(status='ok',network='mainnet',git_commit_full=BUILD,oracle_key_mode='removed',
              mainnet_ready=True,submit_ready=True)


def changed(source, path, value):
    data = deepcopy(source)
    branch = data
    for part in path[:-1]:
        branch = branch[part]
    branch[path[-1]] = value
    return data


def capture(action, body):
    return dict(method='GET',path='/api'+action.split(' ',1)[1],status=200,body=body)


def visitor():
    page = '/explore'
    return dict(page=page,requests=[dict(method='GET',path=path) for path in (page,FRONTEND['asset'])],
                walletRequests=0,document=dict(status=200,url=page,marker='.ev-directory',
                                               visible=True,release=FRONTEND))


def examples():
    # These are validator inputs only, deliberately different from the observer's database records.
    figures = dict(total_covenants=9,indexed_covenants=9,active_covenants=3,funded_covenants=3,
                   verified_empty_covenants=4,unverified_covenants=2,paid_covenants=1,
                   verified_covenants=1,tvl_kas=19.36,verified_balance_kas=5.02)
    closed = dict(roster_funding_closed=True,capability_code='parimutuel_recovery_only',
                  capability_reason='Recovery remains available.')
    current = dict(closed,id='fixture-a',event_id='fixture-a',request_claimed=True,
                   fee_bps=200,has_locked_tickets=False,ticket_chain_status_verified=True)
    prior = dict(current,id='fixture-b',event_id='fixture-b',request_claimed=False,
                 has_locked_tickets=True,ticket_chain_status_verified=False)
    counts = dict(invalid=0,overdue=1,pending=1,quarantined=0,settled=0,settlement_unverified=0,
                  unavailable=0,usable=0)
    alert = dict(event_id='fixture-b',lifecycle='resolution_overdue',attestor_status='pending')
    report = dict(effective_directive='script-src',blocked='https://assets.invalid',
                  document_path='/studio/c/:id',report_disposition='report',count=4,last_seen=1234)
    return {
        'GET /status':dict(figures,status='ok',network='mainnet',git_commit_full=BUILD,
                           node_connected=True,funded_at_deploy_kas=19.36),
        'GET /analytics':dict(figures,network='all',value_at_deploy_kas=19.36),
        'GET /stats':dict(network='all',summary=dict(figures,funded_at_deploy_kas=19.36,
            confirmed_payments=1,treasury_inflow_sompi='9007199254740993')),
        'GET /markets':dict(closed,ok=True,markets=[current],legacy_markets=[prior]),
        'GET /event-index':dict(closed,ok=True,events=[current,prior]),
        'GET /events/attestor-monitor':dict(ok=True,counts=counts,alerts=[alert]),
        'GET /csp-reports/summary':dict(ok=True,days=7,rows=[report],distinct_rows=1,
                                       total_reports=4,max_rows=200),
    }


class Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = api.contracts()

    def test_handler_bindings_and_distinct_oracles(self):
        self.assertEqual(len(self.rules),22)
        self.assertLessEqual(self.rules.keys(),minimum().keys())
        self.assertEqual(examples().keys(),api.PUBLIC)
        checked = {}
        for key, rule in self.rules.items():
            with self.subTest(key=key):
                for binding in [rule['implementation'],rule['router'],rule['observer'],*rule['sources']]:
                    name = binding['path']
                    if name not in checked:
                        checked[name] = (binding,source_file(binding).read_text())
                    self.assertEqual(checked[name][0],binding)
                self.assertIn(rule['entry'],checked[rule['implementation']['path']][1])
                self.assertEqual(rule['liveMode'],'read-only')
                cases = rule['cases']
                for case in ('positive','negative'):
                    self.assertEqual(source_file(cases[case]['test']),api.PROBE)
                self.assertEqual(source_file(cases['live']['test']),api.OBSERVER.resolve())
                self.assertNotEqual(encode(cases['positive']['expected']),encode(cases['negative']['expected']))
                if '/platform/pending' in key:
                    self.assertIn(api.FIXTURE_DIGEST,[f['sha256'] for f in rule['sources']])
        with patch.object(api,'FIXTURE_DIGEST','00'*32),self.assertRaisesRegex(ValueError,'fixture'):
            api.contracts()

    def test_exact_ignored_test_is_required_in_private_namespace(self):
        with patch.object(api_more_indexed.socket,'if_nameindex',return_value=[(1,'lo'),(2,'eth0')]), \
                patch.object(api.subprocess,'run') as execute:
            with self.assertRaisesRegex(ValueError,'loopback'):
                api.observe(None)
            execute.assert_not_called()
        for test in (api.TEST,api.CHALLENGE,api.PERSISTENCE):
            sample = ('test '+test+' ... COVEX_ADDITIONAL {"group":1}\nok\n\n'
                      'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;\n')
            self.assertEqual(api.parse(sample,test),{'group':1})
            for bad in ('',sample+sample,'prefix '+sample,sample.replace('0 ignored','1 ignored'),
                        sample.replace('1 passed','0 passed'),sample.replace(test,'other'),
                        sample.replace('{"group":1}','{}'),sample.replace('{"group":1}','{"g":1,"g":2}'),
                        sample.replace('{"group":1}','{"g":NaN}')):
                with self.subTest(test=test,log=bad),self.assertRaises(ValueError):
                    api.parse(bad,test)
            with self.assertRaises(ValueError):
                api.parse(sample,'other')

    def test_fail_closed_before_emitting_the_handler_report(self):
        integrity = dict(concurrent=dict(retained=True,statuses=[200,409]),sub_sompi=400,
                         partial=[],read_outages=[])
        storage = dict(initial_http=503,initial_ok=False,after_failure=404,retry_created=True,
                       update_http=503,update_ok=False,prior_record_visible=True)
        for path, replacement in [(('concurrent','retained'),False),(('concurrent','statuses'),[200,200]),
                                  (('sub_sompi',),200),(('partial',),['/stats']),(('read_outages',),['/status'])]:
            with self.subTest(path=path), patch.object(api,'run',return_value=changed(integrity,path,replacement)) as run:
                with self.assertRaisesRegex(ValueError,'concurrency'):
                    api.observe(None)
                run.assert_called_once_with(api.CHALLENGE)
        for field in storage:
            with self.subTest(field=field), patch.object(api,'run',side_effect=[
                    integrity,changed(storage,(field,),None)]) as run:
                with self.assertRaisesRegex(ValueError,'storage'):
                    api.observe(None)
                self.assertEqual(run.call_args_list,[call(api.CHALLENGE),call(api.PERSISTENCE)])
        # Supplying a second copy of an earlier result must not overwrite
        # evidence from the independent process, even if it matches exactly.
        duplicate = {'api:POST /chess-table/:id':dict(positive=dict(concurrent=integrity['concurrent']),negative={}),
                     'api:POST /platform/pending':dict(negative={}),
                     'api:POST /platform/pending/:id/signatures':dict(negative={})}
        with patch.object(api,'run',side_effect=[integrity,storage,duplicate]) as run:
            with self.assertRaisesRegex(ValueError,'duplicate'):
                api.observe(None)
            self.assertEqual(run.call_args_list,[call(api.CHALLENGE),call(api.PERSISTENCE),call(api.TEST)])

    def test_read_only_release_identity_and_public_envelopes(self):
        for action, body in examples().items():
            with self.subTest(action=action):
                sample = capture(action,body)
                expected = self.rules['api:'+action]['cases']['live']['expected']
                self.assertEqual(api.live_observation(action,BUILD,HEALTH,sample),expected)
                for bad in (dict(sample,method='POST'),dict(sample,path='/api/other'),dict(sample,status=503),
                            dict(sample,status=200.0),dict(sample,body=None),dict(sample,body={'ok':True}),
                            dict(sample,body=dict(body,ok=False)),dict(sample,body=dict(body,error='unavailable')),
                            dict(sample,body=dict(body,status='unavailable'))):
                    with self.assertRaises(ValueError):
                        api.live_observation(action,BUILD,HEALTH,bad)
                with self.assertRaises(ValueError):
                    api.live_observation(action,'cd'*20,HEALTH,sample)
                with self.assertRaises(ValueError):
                    api.live_observation(action,BUILD,dict(HEALTH,mainnet_ready=False),sample)

    def test_capture_rejects_unreconciled_data_or_exposed_identifiers(self):
        documents = examples()
        changes = [
            ('/status',('node_connected',),False),('/status',('git_commit_full',),'ab'*20),
            ('/status',('network',),'all'),('/status',('funded_covenants',),False),
            ('/status',('paid_covenants',),2),('/status',('total_covenants',),10),
            ('/analytics',('indexed_covenants',),9007199254740993),
            ('/analytics',('value_at_deploy_kas',),19.35),('/analytics',('unverified_covenants',),0),
            ('/analytics',('verified_balance_kas',),5.001),('/analytics',('verified_balance_kas',),float('nan')),
            ('/analytics',('verified_balance_kas',),-0.0),('/stats',('summary','tvl_kas'),-0.0),
            ('/stats',('summary','treasury_inflow_sompi'),9007199254740993),
            ('/stats',('summary','verified_balance_kas'),None),('/stats',('summary','confirmed_payments'),True),
            ('/markets',('roster_funding_closed',),False),('/markets',('markets',0,'fee_bps'),10001),
            ('/markets',('legacy_markets',0,'request_claimed'),True),('/markets',('legacy_markets',),None),
            ('/event-index',('events',0,'roster_funding_closed'),False),
            ('/event-index',('events',1),documents['GET /event-index']['events'][0]),
            ('/event-index',('events',0,'ticket_chain_status_verified'),None),
            ('/events/attestor-monitor',('counts','pending'),True),
            ('/events/attestor-monitor',('alerts',0,'lifecycle'),'pending'),
            ('/events/attestor-monitor',('alerts',),None),
            ('/csp-reports/summary',('rows',0,'blocked'),'https://assets.invalid/private.js'),
            ('/csp-reports/summary',('rows',0,'document_path'),'/studio/c/private-event'),
            ('/csp-reports/summary',('rows',0,'raw'),'private'),
            ('/csp-reports/summary',('rows',0,'count'),0),('/csp-reports/summary',('total_reports',),3),
        ]
        for path, field, value in changes:
            action = 'GET '+path
            with self.subTest(action=action,field=field),self.assertRaises(ValueError):
                api.public_document(action,changed(documents[action],field,value),BUILD)

    def test_protected_capture_has_no_lookup_wallet_or_mutation(self):
        for key, rule in self.rules.items():
            action = key[4:]
            if action in api.PUBLIC:
                continue
            with self.subTest(action=action):
                expected = rule['cases']['live']['expected']
                self.assertEqual(api.live_observation(action,BUILD,HEALTH,visitor(),FRONTEND),expected)
                for bad in [dict(visitor(),walletRequests=1),changed(visitor(),('document','visible'),False),
                            changed(visitor(),('requests',0,'method'),'POST')]:
                    with self.assertRaises(ValueError):
                        api.live_observation(action,BUILD,HEALTH,bad,FRONTEND)
                route = '/'.join('sample' if p.startswith(':') else p for p in action.split(' ',1)[1].split('/'))
                for other in (route,route+'/', '/api'+route,'/api'+route+'/', '/api/platform/pending/sample'):
                    bad = visitor()
                    bad['requests'].append(dict(method='GET',path=other))
                    with self.assertRaisesRegex(ValueError,'attempted'):
                        api.live_observation(action,BUILD,HEALTH,bad,FRONTEND)
        with self.assertRaises(ValueError):
            api.live_observation('GET /other',BUILD,HEALTH,visitor(),FRONTEND)

class Packet(unittest.TestCase):
    def test_exact_real_responses_and_negative_mutations(self):
        folder, pin = PACKET
        scope = pinned(folder/'scope.json',pin)
        rules = api.contracts()
        group, index, receipts = inspect_packet(folder,pin,scope['artifact'],minimum(),dict(additional=rules))
        self.assertEqual(group,'additional')
        self.assertEqual(index.keys(),rules.keys())
        self.assertEqual(len(receipts),len(rules)*2)
        raw = pinned(folder/'observations.json',scope['observations'])
        assess(raw,rules)
        for key in raw:
            for case, other in [('positive','negative'),('negative','positive')]:
                with self.subTest(key=key,case=case),self.assertRaisesRegex(ValueError,'unmatched'):
                    assess(changed(raw,(key,case),raw[key][other]),rules)
        for action,case,path,value in [
            ('POST /chess-table/:id','positive',('concurrent','statuses'),[200,200]),
            ('POST /chess-table/:id','negative',('sub_sompi_http',),200),
            ('POST /chess-table/:id','positive',('legacy_fee',),0),
            ('POST /chess-table/:id','positive',('decimal_fee',),201),
            ('POST /chess-table/:id','negative',('invalid_fees','below','success'),True),
            ('POST /chess-table/:id','negative',('invalid_fees','quoted','error'),'invalid fee'),
            ('POST /chess-table/:id','negative',('still_absent',),False),
            ('GET /chess-table/:id','positive',('chess','stakeKas'),'10.00000000'),
            ('GET /markets','positive',('visible',),2),
            ('GET /markets/:id','positive',('intent','stake_sompi'),1_000_000_000),
            ('GET /markets/:id','positive',('fee_sompi',),1_234_566),
            ('GET /event-index','positive',('roster_funding_closed',),False),
            ('GET /events/attestor-monitor','negative',('claims',),['alerts','counts']),
            ('GET /markets/:id/bids/:bid_id/spec','positive',('ok',),True),
            ('POST /platform/pending','negative',('persistence','after_failure'),200),
            ('GET /platform/pending','positive',('public','signed'),2),
            ('GET /platform/pending/:id','positive',('same_expiry',),False),
            ('POST /platform/pending/:id/signatures','positive',('idempotent',),False),
            ('POST /platform/pending/:id/signatures','negative',('persistence','prior_record_visible'),False),
            ('POST /csp-report','positive',('stored',0,'report_json'),'{"private":"sample"}'),
            ('GET /csp-reports/summary','positive',('group','document_path'),'/studio/c/private-event'),
            ('GET /status','positive',('figures','verified_balance_kas'),'11.25'),
            ('GET /stats','negative',('sanitized',),False),
            ('GET /stats','positive',('summary','funded_covenants'),2),
            ('GET /analytics','negative',('owner','http'),200),
            ('GET /analytics','positive',('absent','tvl_kas'),'-0.0'),
            ('GET /analytics','positive',('absent','verified_balance_kas'),'-0.0'),
            ('GET /analytics','positive',('all_networks','total_covenants'),0),
        ]:
            with self.subTest(action=action,path=path),self.assertRaisesRegex(ValueError,'unmatched'):
                assess(changed(raw,('api:'+action,case,*path),value),rules)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--packet',nargs=2,metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    tests = unittest.defaultTestLoader.loadTestsFromTestCase(Contracts)
    if args.packet:
        PACKET = Path(args.packet[0]), args.packet[1]
        tests.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(Packet))
    raise SystemExit(0 if unittest.TextTestRunner(verbosity=2).run(tests).wasSuccessful() else 1)
