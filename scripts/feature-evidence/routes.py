"""Measure legacy URL behavior against a fixed, independently reviewed routing policy."""
import argparse
import json
from pathlib import Path
import subprocess

from check import ROOT, digest, encode, minimum, require, unique, verify_action
from studio import binding, manifest, write

PROBE = Path(__file__).with_name('routes-probe.mjs')
ROUTER = ROOT/'frontend/src/App.jsx'
# Destination policy deliberately comes from neither the route inventory nor
# the implementation. A newly added redirect must undergo its own review.
BOOKMARKS = {
    '/': ('Interactive Covenants on Kaspa', 'home', [
        '/markets', '/pools', '/raffle', '/vault', '/switch', '/sealed', '/gift', '/agree',
        '/predict', '/zk-market', '/zk-market/job/:id', '/chess', '/tictactoe',
        '/kaspa-chess-event', '/checkers']),
    '/build#claim': ('Build a covenant', 'empty claim lookup', [
        '/markets/:id', '/raffle/:id', '/raffle-king']),
    '/build': ('Build a covenant', 'code only', [
        '/fix', '/covenant', '/templates', '/zk-studio', '/zk', '/guide']),
    '/build?paid=1': ('Build a covenant', 'code only', ['/premium', '/paid-builder']),
    '/build?phase=logic': ('Build a covenant', 'code only', ['/advanced']),
    '/studio': ('Studio', 'project picker', ['/composer']),
    '/explore': ('Explore listings', 'public listings', ['/studio/c/raffle']),
    '/recover': ('Recover funds from a covenant', 'empty recovery lookup', [
        '/deploy/enforced', '/deploy/paid']),
    '/about': ('Build and fund a covenant. Design and publish in Studio.', 'guide', ['/learn']),
    '/opcodes': ('Every opcode Kaspa names.', 'opcode directory', ['/cookbook', '/atlas']),
    '/tools/cold-recovery/': ('Spend a covenant offline', 'reader downloads', ['/tool']),
}
OLD_ID = '8e'*32
STALE = '?claim='+'b5'*32+'&mode=spend&step=fund&new=1&vprog=treasury&rehearsal=treasury#claim'


def expected(destination, title, screen, reload):
    view = dict(address=destination, heading=title, screen=screen)
    return dict(view=view, afterReload=view if reload else None, back='/readme',
                staleReference=False, writes=0, walletRequests=0, dialogs=0)


def contracts():
    result = {}
    for destination, (title, screen, routes) in BOOKMARKS.items():
        for path in routes:
            key = 'route:'+path
            require(key not in result, 'duplicate bookmark')
            result[key] = {
                'version': 'covex.legacy-links.v1',
                'owner': 'Site navigation',
                'implementation': binding(ROUTER),
                'entry': f'<Route path="{path}"',
                'expectedSource': 'Reviewed destinations and inactive controls in routes.py',
                'liveMode': 'read-only',
                'boundary': 'From /readme follow the plain bookmark and return. No provider, submission or download.',
                'cases': {
                    case: dict(test=binding(PROBE), observer='render',
                               expected=expected(destination, title, screen, case == 'negative'))
                    for case in ('positive', 'negative', 'live')
                },
            }
    for path in ('/dev/chess-play', '*'):
        address = '/archived/unknown' if path == '*' else path
        result['route:'+path] = {
            'version': 'covex.legacy-links.v1',
            'owner': 'Site navigation',
            'implementation': binding(ROUTER),
            'entry': f'<Route path="{path}"',
            'expectedSource': 'No development fixture or unregistered product route in public builds',
            'liveMode': 'absence',
            'boundary': 'From /readme inspect the missing page with an empty search field and go back.',
            'cases': {
                case: dict(test=binding(PROBE), observer='render',
                           expected=expected(address+(STALE if case=='negative' else ''),
                                             'Page not found', 'empty missing page', case=='negative'))
                for case in ('positive', 'negative', 'live')
            },
        }
    return result


def requests(features):
    jobs = []
    for key in features:
        path = '/archived/unknown' if key == 'route:*' else key.removeprefix('route:')
        jobs.append(dict(key=key, case='positive', url=path.replace(':id', 'archived')))
        jobs.append(dict(key=key, case='negative', url=path.replace(':id', OLD_ID)+STALE))
    return jobs


def assess(observations, features):
    require(type(observations) is dict and observations.keys() == features.keys() and features,
            'missing or unexpected route observations')
    failures = []
    for key, feature in features.items():
        readings = observations[key]
        require(type(readings) is dict and readings.keys() == {'positive','negative'},
                key+' needs both offline cases')
        for case, actual in readings.items():
            if encode(actual) != encode(feature['cases'][case]['expected']):
                failures.append(f'{key} {case}')
    require(not failures, 'unmatched route observations: '+', '.join(failures))


def collect(bundle, folder):
    bundle = bundle.resolve(strict=True)
    folder = folder.resolve()
    require(not folder.is_relative_to(ROOT) and not folder.is_relative_to(bundle),
            'choose a private output directory')
    folder.mkdir(mode=0o700, exist_ok=False)
    declarations, features = minimum(), contracts()
    require(features.keys() <= declarations.keys(), 'missing route declarations')
    files = manifest(bundle)
    candidate = write(folder, 'artifact.json', files)
    catalog = write(folder, 'catalog.json', dict(declarations=declarations, features=features))
    raw = subprocess.check_output(['node', PROBE, bundle], input=encode(requests(features)), timeout=360)
    observations = json.loads(raw, object_pairs_hook=unique)
    report = write(folder, 'observations.json', observations)
    assess(observations, features)
    require(manifest(bundle) == files and minimum() == declarations and contracts() == features,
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


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    result = collect(args.bundle, args.directory)
    print('Offline bookmark checks:', len(result['checked']))
    print('Release coverage remains open. Missing contracts:', len(result['missingContracts']))
    print('Scope SHA-256', digest(encode(result)))
