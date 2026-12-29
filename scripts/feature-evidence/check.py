"""Reconcile reviewed feature expectations with independent outcome receipts.

This checker does not run release actions. A decision about which claims are
supported and the validity of each observer still needs independent review.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
STAGES = ('FINAL1', 'FINAL2', 'LIVE1', 'LIVE2')
OBSERVERS = {'storage', 'reopen', 'file', 'read-back', 'native', 'ledger', 'render', 'policy'}
LIVE = {'read-only', 'browser-local', 'absence'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(',', ':')).encode()


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, 'duplicate field '+key)
        out[key] = value
    return out


def pinned(path, expected):
    require(not path.is_symlink() and path.is_file(), 'missing regular file '+path.name)
    data = path.read_bytes()
    require(digest(data) == expected, 'wrong digest for '+path.name)
    value = json.loads(data, object_pairs_hook=unique)
    require(type(value) is dict, 'expected object in '+path.name)
    return value


def minimum():
    """Compute claims without looking at the results or their test runner."""
    source = json.loads(subprocess.check_output(
        [sys.executable, '-B', ROOT/'scripts/inventory-phase1.py'], cwd=ROOT))
    inventory = {}

    def add(key, row):
        require(key not in inventory, 'ambiguous declaration '+key)
        inventory[key] = digest(encode(row))

    for row in source['routes']:
        add('route:'+row['path'], row)
    for row in source['service_handlers']:
        add('{surface}:{method} {path}'.format(**row), row)
    templates = json.loads((ROOT/'shared/templates-catalog.json').read_bytes(),
                           object_pairs_hook=unique)['templates']
    require(source['templates'] == [row['id'] for row in templates], 'template source changed')
    for row in templates:
        add('template:'+row['id'], row)
    registry = json.loads((ROOT/'shared/covenant-actions/registry.json').read_bytes(),
                          object_pairs_hook=unique)
    for kind, entry in registry.items():
        for action in entry['actions']:
            add('branch:'+kind+'/'+action['branch'], action)

    # These are data-only declarations. Do not start the wallet or evaluate
    # scripts while inspecting a release. A changed declaration requires review.
    declarations = [
        ('wallet', 'developerApi', 'WALLET_PROVIDER_METHODS', r"^  '([^']+)',"),
        ('docs', 'developerApi', 'API_ENDPOINTS', r"^    id: '([^']+)',"),
        ('author', 'studioAuthoring', 'ACTIONS', r"^  '([^']+)',"),
        ('bridge', 'platform/bridge', 'METHODS', r"^  '([^']+)':"),
        ('adapter', 'walletSendAdapters', 'WALLET_SEND_CONTRACTS', r'^  (\w+): \{'),
    ]
    for kind, path, symbol, pattern in declarations:
        src = (ROOT/'frontend/src/lib'/(path+'.js')).read_text()
        match = re.search(r'^export const '+symbol+r' = (?:Object\.freeze|deepFreeze)\((.*?)^(?:\]|})\);',
                          src, re.M | re.S)
        require(match, 'review declaration format '+symbol)
        names = re.findall(pattern, match[1], re.M)
        require(names, 'no actions found in '+symbol)
        for name in names:
            add(kind+':'+name, [name, match[1]])
    pages = ROOT/'frontend/src/pages'
    home = (pages/'Explorer.jsx').read_text()
    gallery = (pages/'studio-ide/LocalGallery.jsx').read_text()
    for link in ('new', 'import'):
        url = '/studio?'+link+'=1'
        require(f'to="{url}"' in home and f"params.has('{link}')" in gallery,
                'review missing Studio entry '+url)
        add('journey:studio-'+link, url)
    return inventory


def source_file(spec):
    require(type(spec) is dict and set(spec) == {'path','sha256'}, 'missing source or test binding')
    path = (ROOT/spec['path']).resolve()
    require(path.is_relative_to(ROOT) and not Path(spec['path']).is_absolute()
            and path.is_file() and path.stat().st_size > 0, 'missing source or test file')
    require(digest(path.read_bytes()) == spec['sha256'], 'source or test changed '+spec['path'])
    return path


def verify_action(key, contract, results, folder, candidate, stage):
    for field in ('owner', 'boundary', 'expectedSource'):
        require(type(contract.get(field)) is str and contract[field].strip(), 'missing '+field)
    require(contract.get('liveMode') in LIVE, 'unsafe or missing live disposition')
    if key.startswith(('operator:', 'unmounted:', 'route:/dev/')):
        require(contract['liveMode'] == 'absence', 'non-public feature requires public absence evidence')
    code = source_file(contract['implementation'])
    entry = contract['entry']
    require(type(entry) is str and entry.strip() and entry.encode() in code.read_bytes(),
            'missing implementation entry')
    cases = contract['cases']
    require(set(cases) == {'positive', 'negative', 'live'}, 'incomplete expected outcomes')
    require(encode(cases['positive']['expected']) != encode(cases['negative']['expected']),
            'positive and negative expectations are indistinguishable')
    for rule in cases.values():
        require(type(rule) is dict and set(rule) == {'test','observer','expected'}, 'invalid case')
        require(source_file(rule['test']) != code, 'implementation cannot be its own test')
        require(rule['observer'] in OBSERVERS, 'unknown observer')
        require(type(rule['expected']) is dict and rule['expected'], 'no expected observation')
    needed = {'positive', 'negative'}
    if stage.startswith('LIVE'):
        needed.add('live')
    require(type(results) is dict and set(results) == needed, 'wrong receipt set')
    for case in sorted(needed):
        pin = results[case]
        require(type(pin) is str and re.fullmatch('[a-f0-9]{64}', pin), 'invalid '+case+' receipt pin')
        receipt = pinned(folder/(pin+'.json'), pin)
        rule = cases[case]
        mode = contract['liveMode'] if case == 'live' else 'isolated'
        identity = dict(candidate=candidate, stage=stage, feature=key, case=case, mode=mode,
                        test=rule['test']['sha256'], observer=rule['observer'], status='passed',
                        contract=digest(encode(contract)))
        require(set(receipt) == {*identity, 'observed'} and
                all(receipt[k] == v for k,v in identity.items()), 'wrong or incomplete '+case+' receipt')
        require(encode(receipt['observed']) == encode(rule['expected']),
                case+' independent outcome did not match')


def verify(catalog, receipts, folder, candidate, stage, declarations):
    require(stage in STAGES and re.fullmatch('[a-f0-9]{64}', candidate), 'invalid stage or candidate')
    require(set(catalog) == {'declarations','features'}, 'unknown catalog properties')
    require(catalog['declarations'] == declarations and declarations,
            'review missing or changed source declarations')
    features = catalog['features']
    require(type(features) is dict and set(declarations) <= set(features),
            'missing feature contracts '+str(sorted(set(declarations)-set(features))))
    require(all(key.startswith('claim:') for key in set(features)-set(declarations)),
            'unexpected feature ID')
    require(type(receipts) is dict and set(features) == set(receipts),
            'missing or unexpected feature receipts '+str(sorted(set(features)^set(receipts))))
    for key in sorted(features):
        try:
            verify_action(key, features[key], receipts[key], folder, candidate, stage)
        except (ValueError, KeyError, TypeError, OSError, AttributeError) as error:
            raise ValueError(key+': '+str(error)) from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('inventory')
    check = commands.add_parser('check')
    check.add_argument('catalog', type=Path)
    check.add_argument('receipts', type=Path)
    check.add_argument('--catalog-sha256', required=True)
    check.add_argument('--receipts-sha256', required=True)
    check.add_argument('--candidate', required=True)
    check.add_argument('--stage', required=True, choices=STAGES)
    args = parser.parse_args()
    declarations = minimum()
    if args.command == 'inventory':
        print(json.dumps(declarations, indent=2, sort_keys=True))
        return
    catalog = pinned(args.catalog, args.catalog_sha256)
    receipts = pinned(args.receipts, args.receipts_sha256)
    verify(catalog, receipts, args.receipts.parent, args.candidate, args.stage, declarations)
    print(f"{args.stage}: {len(receipts)} feature contracts matched for {args.candidate}")


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, AttributeError, subprocess.CalledProcessError) as error:
        raise SystemExit('Feature coverage refused: '+str(error))
