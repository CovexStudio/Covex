"""Challenge the combined audit using copies of actual, externally pinned measurements."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from audit import inspect_packet, policies, reconcile
from check import digest, encode, minimum, pinned, source_file, verify
from public_routes import PROBE, contracts
from studio import manifest, write


class PublicRouteContracts(unittest.TestCase):
    """Source checks only. These cannot produce or replace browser receipts."""

    def test_route_partition(self):
        declarations = {key for key in minimum() if key.startswith('route:')}
        assigned = [key for group in policies().values() for key in group if key.startswith('route:')]
        self.assertEqual(len(assigned), len(set(assigned)))
        self.assertEqual(set(assigned), declarations)

    def test_observer_jobs_and_unsigned_fixture(self):
        self.assertIn("'--describe'", PROBE.read_text())
        probe = json.loads(subprocess.check_output(['node', PROBE, '--describe'], timeout=10))
        self.assertCountEqual(['route:'+path for path in probe['routes']], contracts().keys())
        item = probe['unsignedExample']
        self.assertEqual(item['sigs'], {})
        data = json.loads(item['unsigned'])
        self.assertEqual(item['unsigned'], json.dumps(data, sort_keys=True, separators=(',', ':')))
        tx = data['tx']
        self.assertEqual([row['signatureScript'] for row in tx['inputs']], ['', ''])
        self.assertEqual([row['input'] for row in data['slots']], [0, 1])
        self.assertEqual(sum(int(row['utxo']['amount']) for row in tx['inputs']) -
                         sum(int(row['value']) for row in tx['outputs']), 1_000_000)
        self.assertEqual(probe['changedExample']['unsigned'], item['unsigned'])
        self.assertEqual(probe['changedExample']['id'], '0'*64)

    def test_event_inspection_and_no_writes(self):
        opened = {'route:/covenant/:id', 'route:/studio/c/raffle/:covenantId', 'route:/studio/games/:kind'}
        public = contracts()
        self.assertTrue(opened <= public.keys())
        for key, route in public.items():
            self.assertEqual(route['liveMode'], 'read-only')
            self.assertIn(route['entry'], source_file(route['implementation']).read_text())
            self.assertEqual(set(route['cases']), {'positive', 'negative', 'live'})
            for case, spec in route['cases'].items():
                with self.subTest(key=key, case=case):
                    self.assertEqual(source_file(spec['test']), PROBE.resolve())
                    observed = spec['expected']
                    self.assertEqual(observed['detailsControls'], int(key in opened))
                    self.assertEqual([observed[x] for x in ('dialogs', 'writes', 'walletRequests')], [0, 0, 0])
        listings = public['route:/explore']['cases']
        self.assertEqual(listings['positive']['expected']['endedDetails'], '/studio/c/'+'1'*64+'?details')
        self.assertEqual(listings['negative']['expected']['listingDetails'], '/studio/c/'+'3'*64+'?details')
        self.assertEqual(public['route:/deploy']['cases']['live']['expected']['lookups'], [])

    def test_safe_live_cases_are_distinct(self):
        public = contracts()
        for path in ('cosign', 'design', 'studio/c/raffle/:covenantId', 'studio/games/:kind',
                     'studio/w/:cid', 'studio/w/:cid/classic'):
            with self.subTest(path=path):
                cases = public['route:/'+path]['cases']
                self.assertEqual(len({encode(spec['expected']) for spec in cases.values()}), 3)


class AuditChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.artifact = digest(encode(manifest(cls.bundle)))
        cls.declarations, cls.approved = minimum(), policies()
        cls.inputs = {}
        for folder, pin in cls.packets:
            group, _, _ = inspect_packet(folder, pin, cls.artifact, cls.declarations, cls.approved)
            cls.inputs[group] = folder, pin

    def audit(self, packets):
        return reconcile(packets, self.artifact, self.declarations, self.approved)

    def test_exact_partition_and_idempotent_counts(self):
        report, features, index, receipts = self.audit(self.packets)
        expected = set().union(*(actions.keys() for actions in self.approved.values()))
        missing = self.declarations.keys()-expected
        self.assertEqual(report['checked'], sorted(expected))
        self.assertEqual(report['missingContracts'], sorted(missing))
        self.assertEqual(sum(report['missingByKind'].values()), len(missing))
        self.assertEqual(report['checkedCount']+report['missingCount'], len(self.declarations))
        self.assertEqual(len(receipts), len(expected)*2)
        self.assertFalse(report['releaseEligible'])
        doubled, *again = self.audit(list(self.inputs.values())*2)
        self.assertEqual(again, [features,index,receipts])
        self.assertEqual(doubled['duplicates'], dict.fromkeys(expected,1))

    def test_missing_group_refused(self):
        for omitted in self.inputs:
            with self.subTest(omitted=omitted), self.assertRaisesRegex(ValueError, 'missing packet groups'):
                self.audit([packet for name,packet in self.inputs.items() if name!=omitted])

    def test_offline_cannot_pass_full_gate(self):
        _, features, index, _ = self.audit(self.packets)
        catalog = dict(features=features, declarations=self.declarations)
        for stage in ('FINAL1','FINAL2','LIVE1','LIVE2'):
            with self.subTest(stage=stage), self.assertRaisesRegex(ValueError, 'missing feature contracts'):
                verify(catalog, index, Path('.'), self.artifact, stage, self.declarations)

    def test_wrong_candidate_or_external_pin_refused(self):
        folder, pin = self.inputs['public']
        for field in ('candidate','scope'):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'different build|wrong digest'):
                inspect_packet(folder, '0'*64 if field=='scope' else pin,
                               '0'*64 if field=='candidate' else self.artifact, self.declarations, self.approved)

    def challenge(self, target, mutate, reason, group='public'):
        """Even a rewritten packet with updated hashes must retain a valid and independent outcome."""
        origin, pin = self.inputs[group]
        scope = pinned(origin/'scope.json', pin)
        with tempfile.TemporaryDirectory() as output:
            copy = Path(output)
            for name in ('artifact','observations','catalog','receipts'):
                value = pinned(origin/(name+'.json'), scope[name])
                if name == 'receipts':
                    for cases in value.values():
                        for ref in cases.values():
                            write(copy, None, pinned(origin/(ref+'.json'),ref))
                if target == name:
                    mutate(value)
                scope[name] = write(copy, name+'.json', value)
            if target == 'scope':
                mutate(scope)
            amended = write(copy, 'scope.json', scope)
            with self.assertRaisesRegex(ValueError, reason):
                # Include the good copy first. Deduplication must never hide an invalid duplicate.
                self.audit(self.packets+[(copy,amended)])

    def test_dishonest_counts_and_changed_policy(self):
        self.challenge('scope', lambda row:row.update(missingContracts=[]), 'incorrect scope counts')
        self.challenge('scope', lambda row:row.update(stage='LIVE1'), 'offline scope')
        self.challenge('catalog', lambda row:row['declarations'].pop('route:/'), 'changed declarations')
        self.challenge('catalog', lambda row:row['features']['route:/studio'].update(liveMode='absence'),
                       'unrecognized or changed contract')

    def test_missing_swapped_and_extra_receipts(self):
        key = 'route:/explore'
        self.challenge('receipts', lambda row:row.pop(key), 'receipt index')
        self.challenge('receipts', lambda row:row[key].pop('negative'), 'wrong receipt set')
        self.challenge('receipts', lambda row:row[key].update(negative=row[key]['positive']), 'negative receipt')
        self.challenge('receipts', lambda row:row[key].update(live=row[key]['positive']), 'wrong receipt set')

    def test_authoring_and_service_evidence_cannot_be_substituted(self):
        for group, key, case, edited in [
            ('providers','wallet:kaspa_sendTransaction','negative',dict(outcome='accepted')),
            ('providers','wallet:getReceiveAddress','positive',dict(outcome='synthetic connected account')),
            ('adapters','adapter:Kasperia','positive',dict(calls=[])),
            ('adapters','adapter:InApp','negative',dict(attempts=2)),
            ('events','route:/c/:kind','positive',dict(anchor=[12,0,44,44])),
            ('events','route:/studio/p/:key','negative',dict(frames=1)),
            ('events','route:/studio/s/:hash','positive',dict(destination='/studio')),
            ('public','route:/studio/:id','negative',dict(lookedUp=True)),
            ('public','route:/studio/:id','positive',dict(retry=0)),
            ('public','route:/c','negative',dict(destination='https://outside.invalid')),
            ('public','route:/build','negative',dict(lookups=['/api/claim/lookup'])),
            ('public','route:/deploy','negative',dict(disabled=False)),
            ('public','route:/covenant/:id','negative',dict(failure=None)),
            ('public','route:/covenant/:id/studio','negative',dict(reads=['mismatch'])),
            ('public','route:/covenant/:id/fix','positive',dict(restored=False)),
            ('events','bridge:page.share','positive',dict(reads=1)),
            ('events','bridge:page.share','negative',dict(copied=True)),
            ('events','bridge:page.chrome','positive',dict(controls=0)),
            ('events','bridge:page.details','negative',dict(sheets=1)),
            ('events','bridge:page.params','negative',dict(round='3')),
            ('events','bridge:page.theme','negative',dict(radius='8px')),
            ('events','bridge:pages.list','negative',dict(items=[dict(path='../other.html',title='Other')])),
            ('events','bridge:ui.qr','positive',dict(paths=0)),
            ('events','bridge:ui.qr','negative',dict(rejected=False)),
            ('events','bridge:ui.modal','positive',dict(attribution='')),
            ('events','bridge:ui.modal','negative',dict(decision=dict(ok=True))),
            ('events','bridge:data.list','positive',dict(note='')),
            ('events','bridge:data.get','positive',dict(value=None)),
            ('events','bridge:data.get','negative',dict(value=0)),
            ('events','bridge:data.watch','negative',dict(value=dict(stale=False))),
            ('events','bridge:data.unwatch','negative',dict(closed=False)),
            ('events','bridge:data.watch','positive',dict(reads=1)),
            ('events','bridge:data.unwatch','positive',dict(extraReads=1)),
            ('events','route:/studio/c/:kind','negative',dict(frames=1)),
            ('events','route:/studio/c/:kind','negative',dict(controls=1)),
            ('events','route:/studio/c/:kind','positive',dict(controls=0)),
            ('events','route:/c/chess/:hash/:gtx','positive',dict(clocks=0)),
            ('events','route:/c/chess/:hash/:gtx','positive',dict(controls=2)),
            ('events','route:/c/chess/:hash/:gtx','negative',dict(controls=1)),
            ('events','route:/studio/games/chess/:hash/:gtx','negative',dict(absent=False)),
            ('author','author:insert opcode','positive',dict(reopened='51')),
            ('surfaces','api:GET /','positive',dict(document='operator console')),
            ('surfaces','operator:GET /payments','negative',dict(status=200)),
            ('surfaces','unmounted:GET /zkmarket/jobs','negative',dict(status=200)),
        ]:
            with self.subTest(key=key):
                self.challenge('observations', lambda row:row[key][case].update(edited),
                               'unmatched route observations', group=group)

    def test_unrecovered_documents_and_false_readings(self):
        for key in ('about','readme','whitepaper','kaspa','terms','privacy','risk'):
            with self.subTest(key=key):
                self.challenge('observations', lambda row:row['route:/'+key]['negative'].update(unavailable=False),
                               'unmatched route observations', group='reading')
        for key, case, edited in [
            ('terms','positive',dict(accepted='1')),
            ('privacy','negative',dict(leak=True)),
            ('developers','positive',dict(inflow=300.00000001)),
            ('developers','negative',dict(writes=1)),
            ('activity','positive',dict(hiddenAgain=False)),
            ('activity','negative',dict(empty=1)),
            ('address/:addr','positive',dict(filtered='1.00000003 KAS')),
            ('address/:addr','negative',dict(total='1.00000004 KAS')),
            ('embed/covenant/:id','positive',dict(controls=1)),
            ('embed/covenant/:id','negative',dict(missing=1)),
            ('studio/my-covenants','positive',dict(amount='90,071,992.54740992 KAS')),
            ('studio/my-covenants','negative',dict(preserved=False)),
            ('studio/manage','negative',dict(events=1)),
            ('claim','negative',dict(cleared=False)),
            ('sandbox','negative',dict(disabled=False)),
            ('studio/games','negative',dict(modal=1)),
            ('studio/publish','negative',dict(workflow=1)),
            ('recover','positive',dict(disabled=False)),
            ('recover','negative',dict(outputs=1)),
        ]:
            with self.subTest(key=key,case=case,fields=edited):
                self.challenge('observations', lambda row:row['route:/'+key][case].update(edited),
                               'unmatched route observations', group='reading')

    def test_reject_rounded_or_redirected_examples(self):
        for key, case, edited in [
            ('GET /balance/{addr}', 'positive', dict(exact=False)),
            ('GET /address/{addr}', 'negative', dict(stale=True)),
            ('POST /compile', 'positive', dict(body=None)),
            ('POST /broadcast', 'negative', dict(requests=1)),
            ('POST /csp-report', 'positive', dict(count=1)),
            ('GET /profile/name-challenge/{address}', 'negative', dict(calls=3)),
        ]:
            with self.subTest(key=key, case=case, fields=edited):
                self.challenge('observations', lambda row: row['docs:'+key][case].update(edited),
                               'unmatched route observations', group='console')

    def test_invalid_raw_measurements(self):
        for key, case, edited in [
            ('route:/','positive',dict(focusAfter=None)),
            ('route:/','negative',dict(alert='Imported')),
            ('route:/studio','positive',dict(fundingDisabled=False)),
            ('route:/studio','negative',dict(address='/studio/w/'+'a'*63)),
            ('route:/explore','positive',dict(sompi='100000004')),
            ('route:/explore','positive',dict(kas='1.00')),
            ('route:/explore','negative',dict(reopened='true')),
            ('route:/explore','positive',dict(endedDetails=None)),
            ('route:/explore','negative',dict(listingDetails='/studio')),
            ('route:/pricing','positive',dict(detailsControls=1)),
            ('route:/covenant/:id','negative',dict(detailsControls=0)),
            ('route:/cosign','positive',dict(fee='0.01000001')),
            ('route:/cosign','negative',dict(review=1)),
            ('route:/design','positive',dict(required='2')),
            ('route:/design','negative',dict(invalid='false')),
            ('route:/studio/c/raffle/:covenantId','positive',dict(detailsControls=0)),
            ('route:/studio/c/raffle/:covenantId','negative',dict(countdown=1)),
            ('route:/studio/games/:kind','positive',dict(destination='/studio/games')),
            ('route:/studio/games/:kind','negative',dict(clockUnavailable=False)),
            ('route:/studio/w/:cid','positive',dict(sandbox='allow-scripts')),
            ('route:/studio/w/:cid','negative',dict(editor=1)),
            ('route:/studio/w/:cid/classic','positive',dict(variant='default')),
            ('route:/studio/w/:cid/classic','negative',dict(detailsControls=1)),
            ('route:/pricing','positive',dict(amount='300.00000000')),
            ('route:/pricing','negative',dict(finderActions=1)),
            ('route:/opcodes','positive',dict(compiles='yes')),
            ('route:/opcodes','negative',dict(matches=1)),
            ('route:/roadmap','positive',dict(byte='0xDB')),
            ('route:/roadmap','negative',dict(controls=1,workspace=1)),
        ]:
            with self.subTest(key=key,case=case,fields=edited):
                self.challenge('observations', lambda row:row[key][case].update(edited),
                               'unmatched route observations')
        self.challenge('observations', lambda row:row['toast'].update(saved=1),
                       'inert success control', group='studio')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('--packet', nargs=2, action='append', required=True, metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    AuditChecks.bundle = args.bundle
    AuditChecks.packets = [(Path(src),pin) for src,pin in args.packet]
    unittest.main(argv=[__file__], verbosity=2)
