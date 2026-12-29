"""Reconcile externally pinned offline packets. Success here cannot approve a release."""
import argparse
from collections import Counter
from pathlib import Path

import adapters
import api_additional
import api_more
import api_more_indexed
import api_creator
import api_outcomes
import author
import bridge_more
import console_checks
import event_routes
import providers
import public_routes
import reading
import routes
import studio
import surfaces
from check import ROOT, digest, encode, minimum, pinned, require, verify_action
from studio import manifest, write


def policies():
    return dict(studio=studio.contracts(), bookmarks=routes.contracts(), public=public_routes.contracts(),
                reading=reading.contracts(), console=console_checks.contracts(),
                author=author.contracts(), surfaces=surfaces.contracts(), events=event_routes.contracts(),
                providers=providers.contracts(), adapters=adapters.contracts(), api=api_outcomes.contracts(),
                published=api_more.contracts(), indexed=api_more_indexed.contracts(),
                creator=api_creator.contracts(), additional=api_additional.contracts(),
                bridge_more=bridge_more.contracts())


def inspect_packet(folder, pin, artifact, declarations, approved):
    """Check all levels, including raw observations, before deduplicating."""
    scope = pinned(folder/'scope.json', pin)
    require(scope.keys() == {'stage','artifact','catalog','receipts','observations','checked','missingContracts'}
            and scope['stage'] == 'OFFLINE', 'expected an offline scope')
    require(scope['artifact'] == artifact, 'different build')
    pinned(folder/'artifact.json', artifact)
    catalog = pinned(folder/'catalog.json', scope['catalog'])
    require(catalog.keys() == {'declarations','features'} and catalog['declarations'] == declarations,
            'changed declarations')
    features = catalog['features']
    matches = [name for name, policy in approved.items() if encode(features) == encode(policy)]
    require(len(matches) == 1, 'unrecognized or changed contract set')
    group = matches[0]
    require(features.keys() <= declarations.keys() and scope['checked'] == sorted(features)
            and scope['missingContracts'] == sorted(declarations.keys()-features.keys()), 'incorrect scope counts')
    index = pinned(folder/'receipts.json', scope['receipts'])
    require(index.keys() == features.keys(), 'wrong feature receipt index')
    raw = pinned(folder/'observations.json', scope['observations'])
    if group == 'studio':
        studio.observations_from(encode(raw), features)  # includes the inert toast control
        raw = {key: {case:raw[action] for case,action in cases.items()}
               for key,cases in studio.CASES.items()}
    routes.assess(raw, features)
    receipts = {}
    for key, feature in features.items():
        verify_action(key, feature, index[key], folder, artifact, 'OFFLINE')
        for case, ref in index[key].items():
            receipt = pinned(folder/(ref+'.json'), ref)
            require(encode(receipt['observed']) == encode(raw[key][case]), 'observation differs from receipt')
            receipts[ref] = receipt
    return group, index, receipts


def reconcile(packets, artifact, declarations, approved):
    used, features, index, receipts = {}, {}, {}, {}
    duplicates = Counter()
    for folder, pin in packets:
        group, refs, outcomes = inspect_packet(folder, pin, artifact, declarations, approved)
        used.setdefault(group, []).append(pin)
        for key, feature in approved[group].items():
            if key in features:
                require(encode(features[key]) == encode(feature) and index[key] == refs[key],
                        'conflicting evidence for '+key)
                duplicates[key] += 1
            features[key], index[key] = feature, refs[key]
        receipts.update(outcomes)
    require(used.keys() == approved.keys(), 'missing packet groups '+str(sorted(approved.keys()-used.keys())))
    require(len(receipts) == len(index)*2, 'reused receipt')
    missing = sorted(declarations.keys()-features.keys())
    stats = dict(stage='OFFLINE', releaseEligible=False, artifact=artifact,
                 inputs={name:sorted(pins) for name,pins in used.items()},
                 duplicates=dict(duplicates), totalDeclarations=len(declarations),
                 checked=sorted(features), checkedCount=len(features), receiptCount=len(receipts),
                 missingContracts=missing, missingCount=len(missing),
                 missingByKind=dict(Counter(key.split(':',1)[0] for key in missing)))
    return stats, features, index, receipts


def combine(bundle, folder, packets):
    bundle = bundle.resolve(strict=True)
    folder = folder.resolve()
    require(not folder.is_relative_to(ROOT) and not folder.is_relative_to(bundle)
            and all(not folder.is_relative_to(src.resolve()) for src,_ in packets),
            'choose a private output directory separate from the input packets')
    files = manifest(bundle)
    declarations, approved = minimum(), policies()
    stats, features, index, receipts = reconcile(packets, digest(encode(files)), declarations, approved)
    require(manifest(bundle) == files and minimum() == declarations and policies() == approved,
            'source or artifact changed during audit')
    folder.mkdir(mode=0o700, exist_ok=False)
    write(folder, 'artifact.json', files)
    stats['catalog'] = write(folder, 'catalog.json', dict(declarations=declarations, features=features))
    stats['receipts'] = write(folder, 'receipts.json', index)
    for pin, receipt in receipts.items():
        require(write(folder, None, receipt) == pin, 'noncanonical receipt')
    write(folder, 'audit.json', stats)
    return stats


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('directory', type=Path)
    cli.add_argument('--packet', nargs=2, action='append', required=True, metavar=('DIRECTORY','SCOPE_SHA256'))
    args = cli.parse_args()
    result = combine(args.bundle, args.directory, [(Path(src),pin) for src,pin in args.packet])
    print('Offline actions:', result['checkedCount'], 'of', result['totalDeclarations'])
    print('Unique receipts:', result['receiptCount'], 'Duplicate actions ignored:', sum(result['duplicates'].values()))
    print('Missing contracts:', result['missingCount'], result['missingByKind'])
    print('Audit SHA-256', digest(encode(result)))
    print('No final or live evidence. Release gate remains closed.')
