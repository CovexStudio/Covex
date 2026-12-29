"""Independent checks for publication outcomes and read-only release captures."""
import argparse
from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import patch

import api_more as more
import api_outcomes
from audit import inspect_packet
from check import ROOT, encode, minimum, pinned, source_file
from routes import assess

PACKET = None
BUILD = 'a3'*20
FRONTEND = dict(revision='bb'*20, asset='/assets/index-AB120.js', sha256='dd'*32)
HEALTH = dict(status='ok', network='mainnet', git_commit_full=BUILD, oracle_key_mode='removed',
              mainnet_ready=True, submit_ready=True)


def anonymous():
    """Invented input to the document reader only. No account or real event."""
    key = '51'*32
    owner = 'kaspa:example'
    project = dict(id=key, listed_now=True, creator_hidden_now=False, owner_address=owner,
                   record=dict(name='Example', contracts=[dict(name='Demo')]), revision=2,
                   digest='bc'*32, compiled=dict(Demo=dict(script_hash='ac'*32)),
                   ui=dict(review='passed', version=1),
                   cover=dict(review='passed', sha256=more.digest(b'abc'), type='image/png'))
    removed = dict(success=True, complete=True, studio_complete=True, failed_reads=0, removed=[])
    kinds = [dict(project=key, owner_address=owner, name='Example', kind=dict(slug='demo'))]
    return {
        'GET /explore/removed-pages': removed,
        'GET /platform/kinds': dict(ok=True, kinds=kinds),
        'GET /platform/projects': dict(ok=True, projects=[project]),
        'GET /explore/bundle': dict(
            ok=True, projects=[project], removed=removed, covers_key=more.cover_key([project]),
            instances={key:dict(ok=True, project=key, instances=[])}),
        'GET /explore/covers': dict(
            ok=True, covers_key=more.cover_key([project]),
            covers={key:dict(data='YWJj', type='image/png', sha256=more.digest(b'abc'))}),
    }


def visitor(page):
    marker = {'/explore':'.ev-directory', '/studio':'#ide-picker-title'}[page]
    requests = [dict(method='GET', path=path) for path in (page, FRONTEND['asset'])]
    return dict(page=page, requests=requests, walletRequests=0,
                document=dict(status=200, url=page, marker=marker, visible=True, release=FRONTEND))


def change(document, path, replacement):
    changed = deepcopy(document)
    value = changed
    for part in path[:-1]:
        value = value[part]
    value[path[-1]] = replacement
    return changed


class Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = more.contracts()

    def test_isolated_coverage_and_bindings(self):
        self.assertTrue(self.rules.keys() <= minimum().keys())
        self.assertFalse(self.rules.keys() & api_outcomes.contracts().keys())
        self.assertIn('#[cfg(test)]\nmod api_probe;', (more.SOURCE/'main.rs').read_text())
        self.assertIn('mod more;', (more.SOURCE/'api_probe.rs').read_text())
        for key, rule in self.rules.items():
            with self.subTest(key=key):
                self.assertEqual(source_file(rule['router']), ROOT/'backend/src/main.rs')
                self.assertIn(rule['entry'], source_file(rule['implementation']).read_text())
                self.assertEqual(source_file(rule['observer']), more.OBSERVER.resolve())
                self.assertEqual(rule['liveMode'], 'read-only')
                for dependency in rule['sources']:
                    source_file(dependency)
                specs = rule['cases']
                for case in ('positive', 'negative'):
                    self.assertEqual(source_file(specs[case]['test']), more.PROBE)
                self.assertEqual(source_file(specs['live']['test']), more.OBSERVER.resolve())
                self.assertNotEqual(encode(specs['positive']['expected']), encode(specs['negative']['expected']))

    def test_nonisolated_worker_and_ignored_test_rejected(self):
        with patch.object(more.socket, 'if_nameindex', return_value=[(1, 'lo'), (2,'eth0')]), \
                patch.object(more.subprocess, 'check_output') as execute:
            with self.assertRaisesRegex(ValueError, 'loopback'):
                more.observe(None)
            execute.assert_not_called()
        sample = ('test '+more.TEST+' ... COVEX_PUBLISHED {"result":1}\nok\n\n'
                  'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 1 filtered out;\n')
        self.assertEqual(more.parse(sample), {'result':1})
        for malformed in ('', sample+sample, sample.replace('0 ignored','1 ignored'),
                          sample.replace('1 passed','0 passed'), sample.replace(more.TEST,'other'),
                          sample.replace('{"result":1}', '{}'),
                          sample.replace('{"result":1}', '{"result":1,"result":2}')):
            with self.subTest(log=malformed), self.assertRaises(ValueError):
                more.parse(malformed)

    def test_every_read_includes_verified_identity_and_exact_request(self):
        self.assertEqual(more.PUBLIC, anonymous().keys())
        for action, doc in anonymous().items():
            path = '/api'+action.split(' ',1)[1]
            capture = dict(method='GET', path=path, status=200, body=doc)
            with self.subTest(action=action):
                observed = more.live_observation(action, BUILD, HEALTH, capture)
                self.assertEqual(observed, self.rules['api:'+action]['cases']['live']['expected'])
                with self.assertRaises(ValueError):
                    more.live_observation(action, 'd9'*20, HEALTH, capture)
                for key, value in [('method','POST'), ('path',path+'/'), ('status',503), ('body',{})]:
                    with self.assertRaises(ValueError):
                        more.live_observation(action, BUILD, HEALTH, dict(capture, **{key:value}))

    def test_stale_private_or_incomplete_captures_rejected(self):
        docs = anonymous()
        pid = '51'*32
        for action, path, value in [
            ('/platform/projects', ('projects',0,'record','contracts',0,'source'), 'code'),
            ('/platform/projects', ('projects',0,'compiled','Demo','script_hex'), '00'),
            ('/platform/projects', ('projects',0,'ui','review'), 'pending'),
            ('/platform/projects', ('projects',0,'creator_hidden_now'), True),
            ('/platform/projects', ('projects',0,'owner_address'), more.OWNER),
            ('/platform/kinds', ('kinds',0,'kind','slug'), ''),
            ('/explore/covers', ('covers',pid,'data'), 'YWJk'),
            ('/explore/covers', ('covers',pid,'data'), '!'),
            ('/explore/bundle', ('instances',pid,'node_read'), False),
            ('/explore/bundle', ('instances',), {}),
            ('/explore/bundle', ('projects',0,'revision'), 3),
            ('/explore/bundle', ('removed','studio_complete'), False),
            ('/explore/removed-pages', ('complete',), False),
            ('/explore/removed-pages', ('failed_reads',), 1),
        ]:
            key = 'GET '+action
            invalid = change(docs[key],path,value)
            with self.subTest(action=action,path=path), self.assertRaises(ValueError):
                more.public_document(key,invalid)

    def test_protected_operation_is_blocked_at_either_origin(self):
        for key, feature in self.rules.items():
            action = key[4:]
            if action in more.PUBLIC:
                continue
            expected = feature['cases']['live']['expected']
            page = expected['page']
            trace = visitor(page)
            observed = more.live_observation(action, BUILD, HEALTH, trace, FRONTEND)
            self.assertEqual(observed, expected)
            with self.assertRaises(ValueError):
                more.live_observation(action, BUILD, HEALTH, dict(trace, walletRequests=1), FRONTEND)
            path = '/'.join('index.html' if part.startswith('*') else 'a' if part.startswith(':')
                            else part for part in action.split(' ',1)[1].split('/'))
            for route in [path, path+'/', '/api'+path, '/api'+path+'/']:
                invalid = visitor(page)
                invalid['requests'].append(dict(method='GET', path=route))
                with self.subTest(key=key, route=route), self.assertRaisesRegex(ValueError, 'attempted'):
                    more.live_observation(action, BUILD, HEALTH, invalid, FRONTEND)


class Packet(unittest.TestCase):
    def test_receipts_and_mutations(self):
        folder, pin = PACKET
        scope = pinned(folder/'scope.json', pin)
        contracts = more.contracts()
        group, index, receipts = inspect_packet(folder,pin,scope['artifact'],minimum(),
                                                 dict(published=contracts))
        self.assertEqual(group, 'published')
        self.assertEqual(index.keys(), contracts.keys())
        self.assertEqual(len(receipts), len(contracts)*2)
        raw = pinned(folder/'observations.json',scope['observations'])
        assess(raw, contracts)
        for key in raw:
            for case, other in [('positive','negative'),('negative','positive')]:
                changed = change(raw,(key,case),raw[key][other])
                with self.subTest(key=key,case=case), self.assertRaisesRegex(ValueError,'unmatched'):
                    assess(changed,contracts)
        for route, case, path, replacement in [
            ('/platform/projects/:key/source/:ver/*path','positive',('content-type',),'text/html'),
            ('/platform/projects/:key/asset/:ver/*path','negative',('replaced','status'),200),
            ('/platform/projects/:key/hide-check','positive',('can_hide',),True),
            ('/platform/coins/:cid','positive',('unspent',),False),
            ('/site-bundle/:id/:ver/*path','negative',('standalone',),200),
            ('/site-bundle/:id/:ver/*path','positive',('content-security-policy',),"default-src *"),
            ('/site-data/:id','negative',('problem',),''),
            ('/og/covenant/e/:id','positive',('title',),'North & South on Covex'),
            ('/og-event/:id/:file','negative',('status',),200),
            ('/explore/bundle','positive',('instances',more.ID,'children','sompi'),0),
            ('/explore/covers','negative',('covers',),{more.ID:{}}),
        ]:
            changed = change(raw,('api:GET '+route,case,*path),replacement)
            with self.subTest(route=route,path=path), self.assertRaisesRegex(ValueError,'unmatched'):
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
