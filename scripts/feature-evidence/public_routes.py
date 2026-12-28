"""Measure public route interactions against explicit expectations, entirely offline."""
import argparse
import json
from pathlib import Path
import subprocess

from check import ROOT, digest, encode, minimum, require, unique, verify_action
from routes import ROUTER, assess
from studio import binding, manifest, write

PROBE = Path(__file__).with_name('public-probe.mjs')


def contracts():
    def contract(path, boundary, positive, negative, live=None):
        return {
            'version': 'covex.public-routes.v1',
            'owner': 'Public navigation',
            'implementation': binding(ROUTER),
            'entry': f'<Route path="{path}"',
            'expectedSource': 'Reviewed navigation, persistence and activation boundaries in public_routes.py',
            'liveMode': 'read-only',
            'boundary': boundary,
            'cases': {
                case: dict(test=binding(PROBE), observer='render',
                           expected=dict(value, writes=0, walletRequests=0, dialogs=0))
                for case, value in [('positive', positive), ('negative', negative), ('live', live or positive)]
            },
        }

    ranking = dict(open=True, warning=True)
    unknown = dict(unknown=True, claimsZero=False, action='Review event', ranking=ranking)
    locked = dict(controls=0, unavailable=True)
    # Changing the selection preserves the current fragment. Following the
    # backlink from the opcode directory explicitly targets the section.
    selected = '/roadmap?opcode=OpFieldDefine'
    tx = '7b'*32
    ready = dict(failure=None, reads=['ready'], controls=1, restored=True)
    unavailable = dict(ready, failure='Covenant could not be loaded', reads=['mismatch','ready'])
    editor = '/covenant/'+tx+'/studio'
    claims = dict(sign=0, disabled=True, controls=1)
    # Simulate a 503 from the index and the lookup endpoint. Each read gets
    # two retries, with no transition to wallet confirmation or proof creation.
    interrupted = dict(claims, claim=1, input=tx, reset=True, message='The lookup failed.',
                       lookups=['/api/covenants/'+tx]*3+['/api/claim/lookup']*3)
    return {
        'route:/c': contract(
            '/c', 'Open the historical listings anchor and verify search is available. Reject external next targets.',
            dict(destination='/explore', search=True, controls=1),
            dict(destination='/?next=https%3A%2F%2Foutside.invalid#unknown', focus='explorer-results', controls=1)),
        'route:/build': contract(
            '/build', 'Open the claim section with an empty input. Only simulate unavailable reads and a wrong network offline.',
            dict(interrupted, destination='/build#claim'),
            dict(claims, destination='/build#claim', claim=1, input='kaspatest:invalid', reset=True,
                 message='Use a Kaspa mainnet covenant address.', lookups=[]),
            dict(claims, destination='/build#claim', claim=1, lookups=[])),
        'route:/deploy': contract(
            '/deploy', 'Follow the old link with no inputs. Check the funding step stays locked. Test claim IDs offline only.',
            dict(interrupted, destination='/build?claim='+tx+'#claim'),
            dict(claims, destination='/build?step=fund', claim=0, lookups=[])),
        'route:/covenant/:id': contract(
            '/covenant/:id', 'Inspect a public covenant, open Details and dismiss. Rehearse a mismatched reply offline.',
            dict(ready, destination='/covenant/'+tx), dict(unavailable, destination='/covenant/'+tx),
            dict(controls=1, restored=True)),
        'route:/covenant/:id/studio': contract(
            '/covenant/:id/studio', 'Inspect the disconnected Studio gate and Details. Only retry synthetic failures offline.',
            dict(ready, destination=editor), dict(unavailable, destination=editor),
            dict(controls=1, restored=True)),
        'route:/covenant/:id/fix': contract(
            '/covenant/:id/fix', 'Follow a public legacy page link to Studio without connecting. Rehearse missing and stale records offline.',
            dict(ready, destination=editor, failure='Covenant not found', reads=['missing','ready']),
            dict(unavailable, destination=editor), dict(controls=1, restored=True)),
        'route:/': contract(
            '/', 'Use the community shortcut, open Explore and return via browser Back.',
            dict(links=['/sandbox', '/studio?new=1', '/studio?import=1', '#explorer-results', '/explore'],
                 focus='explorer-results', directory='/explore', back='/', focusAfter='/explore'),
            dict(alert='Choose a valid Studio project JSON file.', back='/', focusAfter='/studio?import=1')),
        'route:/studio/:id': contract(
            '/studio/:id', 'Open a complete Studio ID on a verified public record. In isolation, interrupt the index and try an overlong ID.',
            dict(location='/covenant/'+'7a'*32+'/studio', invalid=0, retry=1, lookedUp=True,
                 after='/covenant/'+'7a'*32+'/studio', controls=1),
            dict(location='/studio/'+'7a'*32+'0', invalid=1, retry=0, lookedUp=False, after='/studio', controls=1),
            dict(controls=1, invalid=0)),
        'route:/studio': contract(
            '/studio', 'Inspect the empty claim form without entering an ID. Return to the picker.',
            dict(address='/build#claim', empty='', editable=True, fundingDisabled=True,
                 workspace='script', back='/studio'),
            dict(alert='Enter a complete 64-character hexadecimal covenant ID.', invalid='true',
                 address='/studio', picker=True)),
        'route:/explore': contract(
            '/explore', 'Open Listing status and ranking only. Do not select or save a listing.',
            dict(unknown, saved='true', reopened='true', records=['3'*64], refund=True,
                 sompi='100000003', kas='1.00000003', spent=0, endedAction='Review event'),
            dict(unknown, saved='false', reopened='false', records=None,
                 error='This browser could not save your change.'),
            live=dict(ranking=ranking)),
        'route:/pricing': contract(
            '/pricing', 'Inspect the calculator at 5 MB and then one byte above. No plan selection or payment.',
            dict(exact='Free', next='Builder', finderActions=1, disabled=False, freeEnabled=True,
                 amount='300.00000001', manual=True, window=True,
                 over='Exceeds the 500 MB MAX wallet limit by 1 byte', overActions=0),
            dict(exact='Free', next='Builder', finderActions=0, disabled=True, freeEnabled=True,
                 invalid='New event size is invalid. Enter both sizes as numbers without units. '
                         'Use 0 or a positive value with up to six decimal places.',
                 invalidActions=0, sizeInvalid='true', usedInvalid='false', help='storage-guidance'),
            live=dict(exact='Free', next='Builder')),
        'route:/opcodes': contract(
            '/opcodes', 'Search for 0xE5 and expand the released byte. Inspect the proposal label and link.',
            dict(name='OpUnknown229', compiles='no', executes='no', activeLinks=0, unavailable=True,
                 back=selected+'#opcodes'),
            dict(name='OpUnknown229', message='No opcode matches that.', matches=0,
                 reset=dict(search='',source=''), restored='OpUnknown229')),
        'route:/roadmap': contract(
            '/roadmap', 'Compare OpFieldDefine to its released byte. Follow the backlink and reload.',
            dict(locked, selected=selected, released='0xE5', restored=selected+'#opcodes',
                 reselected=selected+'#opcodes',
                 selection='OpFieldDefine', byte='0xE5'),
            dict(locked, selection='OpSphincs', byte='0xDB', retired='/roadmap#bigger-picture', workspace=0)),
    }


def measure_routes(bundle, folder, probe, policy):
    def observe(root):
        raw = subprocess.check_output(['node', probe, root], timeout=320)
        return json.loads(raw, object_pairs_hook=unique)

    return measure(bundle, folder, observe, policy)


def measure(bundle, folder, observe, policy):
    """Pin the build and declarations before and after the independent observer runs."""
    bundle = bundle.resolve(strict=True)
    folder = folder.resolve()
    require(not folder.is_relative_to(ROOT) and not folder.is_relative_to(bundle),
            'choose a private output directory')
    folder.mkdir(mode=0o700, exist_ok=False)
    declarations, features = minimum(), policy()
    require(features.keys() <= declarations.keys(), 'missing route declarations')
    files = manifest(bundle)
    candidate = write(folder, 'artifact.json', files)
    catalog = write(folder, 'catalog.json', dict(declarations=declarations, features=features))
    observations = observe(bundle)
    report = write(folder, 'observations.json', observations)
    assess(observations, features)
    require(manifest(bundle) == files and minimum() == declarations and policy() == features,
            'source or artifact changed during observation')
    index = {}
    for key, feature in features.items():
        index[key] = {}
        for case, observed in observations[key].items():
            rule = feature['cases'][case]
            receipt = dict(candidate=candidate, stage='OFFLINE', feature=key, case=case, mode='isolated',
                           test=rule['test']['sha256'], observer=rule['observer'], status='passed',
                           observed=observed, contract=digest(encode(feature)))
            index[key][case] = write(folder, None, receipt)
        verify_action(key, feature, index[key], folder, candidate, 'OFFLINE')
    scope = dict(stage='OFFLINE', artifact=candidate, catalog=catalog, observations=report,
                 receipts=write(folder, 'receipts.json', index), checked=sorted(features),
                 missingContracts=sorted(declarations.keys()-features.keys()))
    write(folder, 'scope.json', scope)
    return scope


def collect(bundle, folder):
    return measure_routes(bundle, folder, PROBE, contracts)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    result = collect(args.bundle, args.directory)
    print('Offline public route checks:', len(result['checked']))
    print('Release coverage remains open. Missing contracts:', len(result['missingContracts']))
    print('Scope SHA-256', digest(encode(result)))
