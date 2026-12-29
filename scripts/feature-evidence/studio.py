"""Collect fresh, scoped Studio observations. This command cannot grade a release."""
import argparse
import json
from pathlib import Path
import subprocess

from check import ROOT, digest, encode, minimum, pinned, require, unique, verify_action

HERE = Path(__file__).resolve().parent
PROBE = HERE/'studio-probe.mjs'
SAMPLE = ROOT/'docs/showcase/nightwalk.studio.json'
GALLERY = ROOT/'frontend/src/pages/studio-ide/LocalGallery.jsx'
CREATE = 'journey:studio-new'
IMPORT = 'journey:studio-import'
CASES = {CREATE: {'positive': 'create', 'negative': 'cancel'},
         IMPORT: {'positive': 'import', 'negative': 'corrupt'}}
EMPTY = dict(saved=0, listed=0, backups=0, paired=False, name=None, revision=None,
             files={}, program=None, alert=None)
# Reviewed starter bytes. Changing the template requires an explicit contract review.
CREATED = dict(saved=1, listed=1, backups=0, paired=True, name='Pine studio', revision=1,
               program={'language':'silverscript', 'source':''}, alert=None, files={
                   'app.js': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
                   'index.html': '4e97c47ff84d43913b81f9360fef2f045e03f6a91e5458ed25f386052cbca2da',
                   'style.css': 'ad91a6eb38cac13fef6d6e4a52e3733cbc857317ed95aa7fce71fea27987f8a0',
               })


def binding(path):
    return {'path': path.relative_to(ROOT).as_posix(), 'sha256': digest(path.read_bytes())}


def contracts():
    sample = pinned(SAMPLE, '4e725f6b03983f531a25227090771bc96b48e6e4c6581b3fe6da319265eece05')
    files = {f['path']: digest(f['data'].encode()) for f in sample['files']}
    imported = dict(CREATED, name='Nightwalk · Launch page', files=files)
    damaged = dict(EMPTY, alert='Project checksum mismatch. Keep the original file and check your copy.')

    def contract(route, entry, reference, success, failure):
        return {
            'version': 'covex.studio.outcomes.v1',
            'route': '/studio?'+route+'=1',
            'owner': 'Studio',
            'implementation': binding(GALLERY),
            'entry': entry,
            'expectedSource': reference,
            'liveMode': 'browser-local',
            'boundary': ('New disposable browser profile only. Use public fixture data and no wallet. '
                         'Check the local copy after reload and close. Never publish or fund.'),
            'cases': {
                case: dict(test=binding(PROBE), observer='storage', expected=value)
                for case, value in [('positive', success), ('negative', failure), ('live', success)]
            },
        }

    return {
        CREATE: contract('new', "blankDesign(data.get('name'))",
                         'docs/studio-projects.md and reviewed starter file digests', CREATED, EMPTY),
        IMPORT: contract('import', 'design = importDesign(',
                         'docs/showcase/README.md and published Nightwalk v1 archive', imported, damaged),
    }


def manifest(root):
    files = {}
    for path in sorted(root.rglob('*')):
        require(not path.is_symlink(), 'unexpected link in artifact')
        if not path.is_dir():
            require(path.is_file(), 'unexpected entry in artifact')
            files[path.relative_to(root).as_posix()] = digest(path.read_bytes())
    require({'index.html', 'release.json', 'studio/index.html'} <= files.keys(), 'missing Studio build')
    return files


def observations_from(raw, features):
    report = json.loads(raw, object_pairs_hook=unique)
    require(type(report) is dict and set(report) == {'create', 'cancel', 'import', 'corrupt', 'toast'},
            'incomplete Studio probe')
    require(encode(report['toast']) == encode(EMPTY), 'inert success control did not stay empty')
    for key, cases in CASES.items():
        for case, action in cases.items():
            require(encode(report[action]) == encode(features[key]['cases'][case]['expected']),
                    f'{key} {case} independent outcome did not match')
    return report


def write(folder, name, data):
    raw = encode(data)
    pin = digest(raw)
    with (folder/(name or pin+'.json')).open('xb') as file:
        file.write(raw)
    return pin


def collect(bundle, folder):
    bundle = bundle.resolve(strict=True)
    folder = folder.resolve()
    require(not folder.is_relative_to(ROOT) and not folder.is_relative_to(bundle),
            'choose a new private evidence directory outside source and build')
    folder.mkdir(mode=0o700, exist_ok=False)
    declarations = minimum()
    features = contracts()
    require(features.keys() <= declarations.keys(), 'Studio actions missing from inventory')
    catalog = {'declarations': declarations, 'features': features}
    artifact = manifest(bundle)
    candidate = write(folder, 'artifact.json', artifact)
    scope = write(folder, 'catalog.json', catalog)
    output = subprocess.check_output(['node', PROBE, bundle], timeout=120)
    observations = observations_from(output, features)
    raw = write(folder, 'observations.json', observations)
    require(artifact == manifest(bundle), 'artifact changed during observation')
    require(contracts() == features and minimum() == declarations, 'source changed during observation')

    receipts = {}
    for key, cases in CASES.items():
        feature = features[key]
        receipts[key] = {}
        for case, action in cases.items():
            receipt = dict(candidate=candidate, stage='OFFLINE', feature=key, case=case, mode='isolated',
                           test=feature['cases'][case]['test']['sha256'], observer='storage', status='passed',
                           observed=observations[action], contract=digest(encode(feature)))
            receipts[key][case] = write(folder, None, receipt)
        verify_action(key, feature, receipts[key], folder, candidate, 'OFFLINE')
    index = write(folder, 'receipts.json', receipts)
    report = dict(stage='OFFLINE', artifact=candidate, catalog=scope, receipts=index, observations=raw,
                  checked=sorted(features), missingContracts=sorted(declarations.keys()-features.keys()))
    write(folder, 'scope.json', report)
    return report


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    args = cli.parse_args()
    result = collect(args.bundle, args.directory)
    print('Offline Studio observations matched for', ', '.join(result['checked']))
    print('Release coverage remains open. Missing contracts:', len(result['missingContracts']))
    print('Scope SHA-256', digest(encode(result)))
