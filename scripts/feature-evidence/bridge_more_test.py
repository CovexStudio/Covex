"""Check creator-bridge bindings, offline packets, substitutions and damaged build detection."""
import argparse
from copy import deepcopy
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from audit import inspect_packet
import bridge_more as bridge
from check import minimum, pinned, source_file
from routes import assess

PACKET = BUNDLE = None


class ContractTests(unittest.TestCase):
    def test_scoped_bindings(self):
        contracts = bridge.contracts()
        self.assertEqual(len(contracts), 41)
        self.assertTrue(contracts.keys() <= minimum().keys())
        for key, spec in contracts.items():
            with self.subTest(key=key):
                self.assertEqual(spec['entry'], "'"+key.removeprefix('bridge:')+"':")
                self.assertIn(spec['entry'], source_file(spec['implementation']).read_text())
                self.assertIn(spec['entry'], source_file(spec['validator']).read_text())
                self.assertEqual(source_file(spec['host']), bridge.HOST)
                self.assertEqual(source_file(spec['sdk']), bridge.SDK)
                for dependency in spec['dependencies']:
                    source_file(dependency)
                self.assertEqual(spec['liveMode'], 'read-only')
                cases = spec['cases']
                self.assertEqual(set(cases), {'positive','negative','live'})
                self.assertEqual(cases['positive']['expected']['entered'], 1)
                self.assertIn('result', cases['positive']['expected'])
                self.assertNotEqual(cases['positive']['expected'], cases['negative']['expected'])
                self.assertEqual(cases['live']['expected']['liveWalletRequests'], 0)
                self.assertEqual(cases['live']['expected']['liveMutations'], 0)
                for case in cases.values():
                    self.assertEqual(source_file(case['test']), bridge.PROBE)
                    self.assertEqual(case['observer'], 'native')


class PacketTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder, pin = PACKET
        cls.scope = pinned(folder/'scope.json', pin)
        cls.contracts = bridge.contracts()
        cls.raw = pinned(folder/'observations.json', cls.scope['observations'])

    def test_packet_and_receipts(self):
        folder, pin = PACKET
        group, index, receipts = inspect_packet(folder, pin, self.scope['artifact'], minimum(),
                                                 dict(bridge_more=self.contracts))
        self.assertEqual(group, 'bridge_more')
        self.assertEqual(index.keys(), self.contracts.keys())
        self.assertEqual(len(receipts), len(self.contracts)*2)
        assess(self.raw, self.contracts)

    def test_reject_substitutions(self):
        for key, cases in self.raw.items():
            for case, other in [('positive','negative'), ('negative','positive')]:
                mutated = dict(self.raw)
                mutated[key] = dict(cases)
                mutated[key][case] = cases[other]
                with self.subTest(method=key, case=case), self.assertRaisesRegex(ValueError, 'unmatched'):
                    assess(mutated, self.contracts)

    def test_details_matter(self):
        for method, case, path, changed in [
            ('storage.clear', 'positive', ('contents','preview:'+bridge.PID+'\0draft'), None),
            ('store.set', 'negative', ('writes',), 1),
            ('history.stats', 'positive', ('result','stats','deposited'), '9007199254740992'),
            ('chain.tx', 'positive', ('result','outputs',1,'amount'), 9007199254740992),
            ('net.get', 'positive', ('requests',0,'credentials'), 'include'),
            ('wallet.connect', 'negative', ('entered',), 0),
            ('steps.due', 'negative', ('error',), 'No steps due'),
            ('ui.download', 'positive', ('trace',5,1), 'Wrong bytes'),
            ('page.explore', 'negative', ('trace',), ['/']),
            ('chat.read', 'negative', ('reads',0,'after'), 8),
            ('attest.list', 'positive', ('result','items'), [{'message':'value:unknown'}]),
        ]:
            mutated = deepcopy(self.raw)
            target = mutated['bridge:'+method][case]
            for part in path[:-1]:
                target = target[part]
            target[path[-1]] = changed
            with self.subTest(method=method), self.assertRaisesRegex(ValueError, 'unmatched'):
                assess(mutated, self.contracts)


class BuildTests(unittest.TestCase):
    def test_refuse_damaged_bundle(self):
        # Only mutate disposable copies. A missing method must not be rescued by the source observer.
        assets = BUNDLE/'assets'
        event, = assets.glob('CreatorEventPage-*.js')
        dispatch, = [f for f in assets.glob('*.js') if b'Not a bridge message.' in f.read_bytes()]
        with TemporaryDirectory() as work:
            scratch = Path(work)
            (scratch/'assets').mkdir()
            (scratch/'site-sdk').mkdir()
            sdk = BUNDLE/'site-sdk/v1.js'
            for source in [event, dispatch, sdk]:
                (scratch/source.relative_to(BUNDLE)).write_bytes(source.read_bytes())
            for source, token, reason in [
                (sdk, 'call(', 'Different site SDK'),
                (event, '"ui.toast":', 'Missing emitted handler for ui.toast'),
                (dispatch, '"history.stats":', 'Missing emitted validator for history.stats'),
            ]:
                with self.subTest(reason=reason):
                    temp = scratch/source.relative_to(BUNDLE)
                    original = source.read_text()
                    self.assertIn(token, original)
                    temp.write_text(original.replace(token, '"removed":'))
                    try:
                        run = subprocess.run(['node', bridge.PROBE, scratch], timeout=30, capture_output=True, text=True)
                        self.assertNotEqual(run.returncode, 0)
                        self.assertIn(reason, run.stderr)
                        self.assertEqual(run.stdout, '')
                    finally:
                        temp.write_text(original)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--packet', nargs=2, metavar=('DIRECTORY','SCOPE_SHA256'))
    cli.add_argument('--bundle', type=Path)
    args = cli.parse_args()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(ContractTests)
    if args.packet:
        PACKET = Path(args.packet[0]), args.packet[1]
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(PacketTests))
    else:
        print('Packet substitution checks require --packet DIRECTORY SCOPE_SHA256.')
    if args.bundle:
        BUNDLE = args.bundle
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(BuildTests))
    else:
        print('Build mutation checks require --bundle DIRECTORY.')
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
