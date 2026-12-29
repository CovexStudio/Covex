"""Independent offline checks for the creator API collector and its policy."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import api_creator as creator
import api_more_indexed
from audit import inspect_packet
from check import encode, minimum, pinned, source_file
from routes import assess

PACKET = None
BUILD = 'a7'*20
FRONTEND = dict(revision='bb'*20, asset='/assets/index-AB120.js', sha256='dd'*32)
HEALTH = dict(status='ok', network='mainnet', git_commit_full=BUILD, oracle_key_mode='removed',
              mainnet_ready=True, submit_ready=True)


def anonymous():
    """Input for the capture validator only. No addresses or real games."""
    ident = '34'*32
    listing = dict(listing_id_hex=ident, vault_hash_hex='36'*32, fee_bps=125,
                   legacy=False, house=False)
    event = dict(listing, source_verified=False, source_sha256=None, status='unknown',
                 tvl_sompi='9007199254740993', tvl_kas='90071992.54740993')
    template = dict(kind='checkers', template_hash=ident,
                    create=dict(retired=True, open=False, route=None), tvl_sompi=0, tvl_kas=0.0,
                    instances=dict(active=[], waiting=[], finished=[]))
    workers = [dict(template_hash=f'{i:064x}') for i in range(8)]
    table = dict(template_hash=ident, mux_template='19'*32, route_templates=workers,
                 listed=False, clock_initial_daa=6000)
    return {
        'GET /chess/tables':dict(success=True, compiler_sha256=creator.PIN, tables=[table]),
        'GET /events/templates':dict(success=True, templates=[template], registry_error=None),
        'GET /events/listings':dict(success=True, listings=[event], publish_fee_range_bps=[100,200]),
        'GET /games/kinds':dict(success=True,kinds=[
            dict(kind='checkers', fee=dict(default_bps=125), entries=['play'])]),
        'GET /games/listings':dict(success=True, listings=[listing], publish_fee_range_bps=[100,200]),
        'GET /marketplace/templates':json.loads(creator.CATALOG.read_bytes()),
    }


def changed(data, path, replacement):
    copy = deepcopy(data)
    node = copy
    for part in path[:-1]:
        node = node[part]
    node[path[-1]] = replacement
    return copy


def visitor(page):
    marker = {'/explore':'.ev-directory', '/studio':'#ide-picker-title'}[page]
    requests = [dict(method='GET',path=path) for path in (page,FRONTEND['asset'])]
    return dict(page=page, requests=requests, walletRequests=0,
                document=dict(status=200, url=page, marker=marker, visible=True, release=FRONTEND))


class Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = creator.contracts()

    def test_handler_bindings_and_oracle(self):
        self.assertEqual(len(self.rules), 25)
        self.assertLessEqual(self.rules.keys(), minimum().keys())
        for key, rule in self.rules.items():
            with self.subTest(key=key):
                self.assertIn(rule['entry'], source_file(rule['implementation']).read_text())
                self.assertEqual(source_file(rule['observer']), creator.OBSERVER.resolve())
                self.assertEqual(rule['liveMode'],'read-only')
                for binding in rule['sources']:
                    source_file(binding)
                cases = rule['cases']
                for case in ('positive','negative'):
                    self.assertEqual(source_file(cases[case]['test']),creator.PROBE)
                self.assertEqual(source_file(cases['live']['test']),creator.OBSERVER.resolve())
                self.assertNotEqual(encode(cases['positive']['expected']), encode(cases['negative']['expected']))

    def test_sandbox_and_test_identity(self):
        with patch.object(api_more_indexed.socket,'if_nameindex',return_value=[(1,'lo'),(2,'eth0')]), \
                patch.object(creator.subprocess,'check_output') as execute:
            with self.assertRaisesRegex(ValueError,'loopback'):
                creator.observe(None)
            execute.assert_not_called()
        sample = ('test '+creator.TEST+' ... COVEX_CREATOR {"group":1}\nok\n\n'
                  'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;\n')
        self.assertEqual(creator.parse(sample),{'group':1})
        for malformed in ('', sample+sample, sample.replace('0 ignored','1 ignored'),
                          sample.replace('1 passed','0 passed'), sample.replace(creator.TEST,'other'),
                          sample.replace('{"group":1}','{}'), sample.replace('{"group":1}','{"g":1,"g":2}')):
            with self.subTest(log=malformed), self.assertRaises(ValueError):
                creator.parse(malformed)

    def test_capture_is_read_only_on_the_approved_build(self):
        self.assertEqual(creator.PUBLIC,anonymous().keys())
        for action,document in anonymous().items():
            path = '/api'+action.split(' ',1)[1]
            capture = dict(method='GET', path=path, status=200, body=document)
            expected = self.rules['api:'+action]['cases']['live']['expected']
            self.assertEqual(creator.live_observation(action,BUILD,HEALTH,capture),expected)
            with self.assertRaises(ValueError):
                creator.live_observation(action,'fa'*20,HEALTH,capture)
            for key, value in [('method','POST'), ('path',path+'/'), ('status',503), ('body',{})]:
                with self.subTest(action=action,field=key), self.assertRaises(ValueError):
                    creator.live_observation(action,BUILD,HEALTH,dict(capture,**{key:value}))

    def test_reject_partial_outages_imprecise_fees_and_reopened_creation(self):
        docs = anonymous()
        for route,path,value in [
            ('/chess/tables',('tables',0,'route_templates'),[]),
            ('/chess/tables',('compiler_sha256',),'00'*32),
            ('/events/templates',('templates',0,'instances_error'),'offline'),
            ('/events/templates',('templates',0,'tvl_sompi'),None),
            ('/events/templates',('templates',0,'create','open'),True),
            ('/events/templates',('registry_error',),'missing'),
            ('/events/listings',('listings',0,'tvl_sompi'),9007199254740993),
            ('/events/listings',('listings',0,'tvl_kas'),'90071992.54740992'),
            ('/events/listings',('listings',0,'source_verified'),True),
            ('/games/listings',('listings',0,'fee_bps'),201),
            ('/games/kinds',('kinds',0,'kind'),'unknown'),
            ('/marketplace/templates',('templates',0,'reality'),'unspecified'),
        ]:
            action = 'GET '+route
            with self.subTest(route=route,path=path),self.assertRaises(ValueError):
                creator.public_document(action, changed(docs[action],path,value))

    def test_no_individual_lookups_wallet_calls_or_challenges(self):
        for key, rule in self.rules.items():
            action = key[4:]
            if action in creator.PUBLIC:
                continue
            expected = rule['cases']['live']['expected']
            page = expected['page']
            trace = visitor(page)
            self.assertEqual(creator.live_observation(action,BUILD,HEALTH,trace,FRONTEND),expected)
            with self.assertRaises(ValueError):
                creator.live_observation(action,BUILD,HEALTH,dict(trace,walletRequests=1),FRONTEND)
            path = '/'.join('a' if part.startswith(':') else part for part in action.split(' ',1)[1].split('/'))
            for route in [path,path+'/', '/api'+path, '/api'+path+'/']:
                invalid = visitor(page)
                invalid['requests'].append(dict(method='GET',path=route))
                with self.subTest(key=key,route=route),self.assertRaisesRegex(ValueError,'attempted'):
                    creator.live_observation(action,BUILD,HEALTH,invalid,FRONTEND)


class Packet(unittest.TestCase):
    def test_actual_receipts_and_mutations(self):
        folder, pin = PACKET
        scope = pinned(folder/'scope.json',pin)
        rules = creator.contracts()
        group,index,receipts = inspect_packet(folder,pin,scope['artifact'],minimum(),dict(creator=rules))
        self.assertEqual(group,'creator')
        self.assertEqual(index.keys(),rules.keys())
        self.assertEqual(len(receipts),len(rules)*2)
        raw = pinned(folder/'observations.json',scope['observations'])
        assess(raw,rules)
        for key in raw:
            for case, other in [('positive','negative'),('negative','positive')]:
                wrong = changed(raw,(key,case),raw[key][other])
                with self.subTest(key=key,case=case),self.assertRaisesRegex(ValueError,'unmatched'):
                    assess(wrong,rules)
        for action,case,path,value in [
            ('GET /claims/:hash','positive',('balance_sompi',),0),
            ('GET /claims/by-cid/:cid','positive',('claim','coin_at_claim','value_sompi'),9007199254740993),
            ('GET /claim/challenge/:hash','positive',('output','again'),True),
            ('GET /profile/name-challenge/:address','positive',('set','other_owner'),True),
            ('GET /profile/attest-challenge/:address','positive',('clear','kas_domain'),'other.kas'),
            ('GET /terminal-config-challenge/:covenant_id','positive',('current','version'),1),
            ('GET /events/templates','negative',('templates',0,'amount','tvl_sompi'),0),
            ('GET /events/templates/:kind','negative',('unreadable','instances_error'),False),
            ('GET /events/listings','negative',('interrupted','tvl_kas'),0.0),
            ('GET /chess/table/:hash/games','negative',('status',),200),
            ('GET /marketplace/templates','positive',('total',),0),
            ('POST /marketplace/publish','positive',('unchanged',),False),
            ('POST /chess/table/:hash/prepare-open','positive',('status',),200),
            ('POST /games/:kind/prepare-create','positive',('body','ok'),True),
        ]:
            wrong = changed(raw,('api:'+action,case,*path),value)
            with self.subTest(action=action,path=path),self.assertRaisesRegex(ValueError,'unmatched'):
                assess(wrong,rules)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--packet', nargs=2, metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    tests = unittest.defaultTestLoader.loadTestsFromTestCase(Contracts)
    if args.packet:
        PACKET = Path(args.packet[0]), args.packet[1]
        tests.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(Packet))
    raise SystemExit(0 if unittest.TextTestRunner(verbosity=2).run(tests).wasSuccessful() else 1)
