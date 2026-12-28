"""Disposable checker tests only. Never creates a release receipt set."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

from check import digest, encode, minimum, pinned, verify, verify_action
from studio import CREATE, CREATED, EMPTY, IMPORT, PROBE, binding, collect, contracts, observations_from

FIXTURE = digest(b'local verifier control, not a release')


class OutcomeChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(work.cleanup)
        cls.output = Path(work.name)/'offline'
        cls.scope = collect(cls.bundle, cls.output)
        cls.test_source = binding(PROBE)
        cls.declarations = minimum()
        cls.observed = pinned(cls.output/'observations.json', cls.scope['observations'])
        print('Isolated control observations:', json.dumps(cls.observed), flush=True)

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.minimum = {CREATE: self.declarations[CREATE]}
        self.contract = contracts()[CREATE]
        self.catalog = {'declarations':self.minimum, 'features':{CREATE:self.contract}}
        self.results = {CREATE:{
            'positive': self.receipt('positive', self.observed['create']),
            'negative': self.receipt('negative', self.observed['cancel']),
        }}

    def receipt(self, case, observation, /, **overrides):
        data = dict(candidate=FIXTURE, stage='FINAL1', feature=CREATE, case=case, mode='isolated',
                    test=self.test_source['sha256'], observer='storage', status='passed',
                    observed=observation, contract=digest(encode(self.contract)))
        raw = encode({**data, **overrides})
        value = digest(raw)
        (self.folder/(value+'.json')).write_bytes(raw)
        return value

    def check(self, phase='FINAL1'):
        verify(self.catalog, self.results, self.folder, FIXTURE, phase, self.minimum)

    def test_scoped_packet_uses_exact_observations_and_holds_full_gate(self):
        catalog = pinned(self.output/'catalog.json', self.scope['catalog'])
        receipts = pinned(self.output/'receipts.json', self.scope['receipts'])
        self.assertEqual(catalog['features'], contracts())
        self.assertEqual(set(receipts), {IMPORT, CREATE})
        self.assertEqual(set(self.scope['missingContracts']), self.declarations.keys()-{IMPORT, CREATE})
        for key, actions in [(IMPORT, ('import','corrupt')), (CREATE, ('create','cancel'))]:
            feature = catalog['features'][key]
            self.assertEqual(feature['liveMode'], 'browser-local')
            for case, action in zip(('positive', 'negative'), actions):
                pin = receipts[key][case]
                receipt = pinned(self.output/(pin+'.json'), pin)
                self.assertEqual(receipt['observed'], self.observed[action])
            verify_action(key, feature, receipts[key], self.output, self.scope['artifact'], 'OFFLINE')
            with self.assertRaisesRegex(ValueError, 'wrong or incomplete'):
                verify_action(key, feature, receipts[key], self.output, self.scope['artifact'], 'FINAL1')
            with self.assertRaisesRegex(ValueError, 'wrong receipt set'):
                verify_action(key, feature, receipts[key], self.output, self.scope['artifact'], 'LIVE1')
        with self.assertRaisesRegex(ValueError, 'missing feature contracts'):
            verify(catalog, receipts, self.output, self.scope['artifact'], 'FINAL1', self.declarations)

    def test_swapped_observations_and_fabricated_success_cannot_pass(self):
        index = pinned(self.output/'receipts.json', self.scope['receipts'])
        for key, other in [(IMPORT, CREATE), (CREATE, IMPORT)]:
            feature = contracts()[key]
            with self.assertRaisesRegex(ValueError, 'wrong or incomplete'):
                verify_action(key, feature, index[other], self.output, self.scope['artifact'], 'OFFLINE')
            for pin in index[key].values():
                (self.folder/(pin+'.json')).write_bytes((self.output/(pin+'.json')).read_bytes())
            for case, pin in index[key].items():
                receipt = pinned(self.output/(pin+'.json'), pin)
                other_pin = index[other][case]
                swapped = pinned(self.output/(other_pin+'.json'), other_pin)['observed']
                for fake in [{}, {'status':'success'}, swapped, dict(receipt['observed'], files={'bogus':'x'})]:
                    with self.subTest(key=key, case=case, fake=list(fake)):
                        raw = encode(dict(receipt, observed=fake))
                        (self.folder/(digest(raw)+'.json')).write_bytes(raw)
                        with self.assertRaisesRegex(ValueError, 'independent outcome'):
                            verify_action(key, feature, {**index[key], case:digest(raw)},
                                          self.folder, self.scope['artifact'], 'OFFLINE')

    def test_collector_rejects_empty_partial_or_fabricated_probe_output(self):
        for report in [{}, {'create':CREATED}, dict(self.observed, create={}),
                       dict(self.observed, toast=CREATED), dict(self.observed, create=self.observed['import']),
                       dict(self.observed, corrupt=EMPTY), dict(self.observed, live=CREATED)]:
            with self.subTest(fields=sorted(report)), self.assertRaises(ValueError):
                observations_from(encode(report), contracts())

    def test_existing_evidence_is_never_reused_or_overwritten(self):
        with self.assertRaises(FileExistsError):
            collect(self.bundle, self.output)

    def test_create_and_cancel_independently_read_after_page_closed(self):
        self.assertEqual(self.observed['create'], CREATED)
        self.assertEqual(self.observed['cancel'], EMPTY)
        self.check()

    def test_noop_submit_reports_success_but_no_project_survives(self):
        self.assertEqual(self.observed['toast'], EMPTY)
        # Recompute the file digest, so a stale digest cannot explain refusal.
        self.results[CREATE]['positive'] = self.receipt('positive', self.observed['toast'])
        with self.assertRaisesRegex(ValueError, 'positive independent outcome did not match'):
            self.check()

    def test_missing_receipt_and_tampered_receipt(self):
        for case, pin in self.results[CREATE].items():
            with self.subTest(case=case):
                path = self.folder/(pin+'.json')
                raw = path.read_bytes()
                path.unlink()
                with self.assertRaisesRegex(ValueError, CREATE+': missing regular file'):
                    self.check()
                path.write_bytes(raw+b' ')
                with self.assertRaisesRegex(ValueError, 'wrong digest'):
                    self.check()
                path.write_bytes(raw)

    def test_discovery_and_coverage_are_not_driven_by_receipts(self):
        with self.assertRaisesRegex(ValueError, 'source declarations'):
            verify(self.catalog, self.results, self.folder, FIXTURE, 'FINAL1', self.declarations)
        self.catalog['features'].clear()
        self.results.clear()
        with self.assertRaisesRegex(ValueError, 'missing feature contracts'):
            self.check()

    def test_missing_implementation_and_unsafe_live_mode(self):
        for field, value, reason in [
            ('implementation', {'path':'absent.js', 'sha256':FIXTURE}, 'missing source'),
            ('entry', 'function noSuchFeature()', 'missing implementation entry'),
            ('liveMode', 'submit', 'unsafe'),
            ('expectedSource', '', 'missing expectedSource'),
        ]:
            with self.subTest(field=field):
                self.catalog['features'][CREATE] = {**self.contract, field:value}
                with self.assertRaisesRegex(ValueError, reason):
                    self.check()

    def test_no_self_approval(self):
        self.contract['cases']['positive']['test'] = self.contract['implementation']
        with self.assertRaisesRegex(ValueError, 'own test'):
            self.check()

    def test_receipt_identity_execution_and_order(self):
        for change in [{'feature':'other'}, {'case':'negative'}, {'status':'skipped'},
                       {'candidate':'a'*64}, {'mode':'read-only'}, {'observer':'toast'},
                       {'test':'a'*64}, {'stage':'FINAL2'}, {'contract': 'a'*64}]:
            with self.subTest(change=change):
                self.results[CREATE]['positive'] = self.receipt('positive', CREATED, **change)
                with self.assertRaisesRegex(ValueError, 'wrong or incomplete'):
                    self.check()

    def test_no_pass_reuse_no_synthetic_live_fallback(self):
        with self.assertRaisesRegex(ValueError, 'wrong or incomplete'):
            self.check('FINAL2')
        with self.assertRaisesRegex(ValueError, 'wrong receipt set'):
            self.check('LIVE1')

    def test_edited_contract_invalidates_receipt(self):
        self.contract['boundary'] = 'Changed observation boundary'
        with self.assertRaisesRegex(ValueError, 'wrong or incomplete'):
            self.check()

    def test_nonpublic_endpoint_cannot_request_a_live_check(self):
        key = 'operator:example'
        declarations = {key: FIXTURE}
        replacement = dict(declarations=declarations, features={key:self.contract})
        with self.assertRaisesRegex(ValueError, 'non-public feature'):
            verify(replacement, {key:{}}, self.folder, FIXTURE, 'FINAL1', declarations)

    def test_type_substitution_cannot_supply_a_count(self):
        self.results[CREATE]['positive'] = self.receipt('positive', {**CREATED,'saved':True})
        with self.assertRaisesRegex(ValueError, 'independent outcome'):
            self.check()

    def test_duplicate_keys_and_changed_pins(self):
        path = self.folder/'index.json'
        path.write_bytes(b'{"saved":1,"saved":0}')
        with self.assertRaisesRegex(ValueError, 'duplicate field'):
            pinned(path, digest(path.read_bytes()))
        with self.assertRaisesRegex(ValueError, 'wrong digest'):
            pinned(path, FIXTURE)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Pass the built frontend directory')
    OutcomeChecks.bundle = Path(sys.argv.pop()).resolve(strict=True)
    unittest.main(verbosity=2)
