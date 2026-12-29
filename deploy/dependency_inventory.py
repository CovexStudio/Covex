"""Offline release input inventory. Emits package identities and pins only."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import sys
import tomllib
from urllib.parse import urlsplit

LOCKS = ('frontend/package-lock.json', 'backend/Cargo.lock', 'backend/toccata-engine/Cargo.lock')


def require(ok):
    if not ok:
        raise ValueError('unsupported or missing lock record')


def identity(value):
    require(isinstance(value, str) and re.fullmatch(r'[@a-zA-Z0-9._+/-]{1,200}', value))
    return value


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result))
    return result


def npm_entries(text):
    lock = json.loads(text, object_pairs_hook=unique)
    require(lock['lockfileVersion'] == 3)
    packages = lock['packages']
    require('' in packages)
    rows = []
    for key, item in sorted(packages.items()):
        if not key:
            continue
        name = identity(item.get('name', key.split('node_modules/')[-1]))
        version = identity(item['version'])
        owner = key
        while packages[owner].get('inBundle') is True:
            owner = owner.rpartition('/node_modules/')[0]
            require(owner and owner in packages)
        parent = packages[owner]
        source = urlsplit(parent['resolved'])
        require(source.scheme == 'https' and source.netloc == 'registry.npmjs.org'
                and not source.query and not source.fragment)
        algorithm, data = parent['integrity'].split('-', 1)
        require(algorithm in ('sha512', 'sha384', 'sha256'))
        require(len(base64.b64decode(data, validate=True)) == hashlib.new(algorithm).digest_size)
        rows.append({'name': name, 'version': version, 'package':identity(key),
               'pin':parent['integrity'], 'bundled':owner != key,
               'install_script':item.get('hasInstallScript') is True,
               'scope':'tooling' if item.get('dev') else 'runtime-candidate',
               'optional':item.get('optional') is True})
    return rows


def cargo_entries(text):
    packages = tomllib.loads(text)['package']
    rows = []
    for item in packages:
        source = item.get('source')
        if not source:
            origin, pin = 'workspace', None
        elif source == 'registry+https://github.com/rust-lang/crates.io-index':
            origin, pin = 'registry', item['checksum']
            require(re.fullmatch('[0-9a-f]{64}', pin))
        else:
            origin, pin = 'pinned-git', source.partition('#')[-1]
            require(re.fullmatch(r'git\+https://github\.com/kaspanet/rusty-kaspa\?tag=v[\d.]+#[0-9a-f]{40}', source))
        rows.append({'name':identity(item['name']), 'version':identity(item['version']),
               'origin':origin, 'pin':pin})
    return rows


def inventory(root):
    records = {}
    for name in LOCKS:
        path = root / name
        require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root.resolve()))
        raw = path.read_bytes()
        parse = npm_entries if name.endswith('.json') else cargo_entries
        packages = parse(raw.decode('utf-8'))
        require(packages)
        records[name] = {'sha256':hashlib.sha256(raw).hexdigest(),
                         'package_count':len(packages), 'packages':packages}
    return {'format':'covex.lock-inventory.v1', 'locks':records}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--baseline', type=Path,
                        help='Fail if any of the three lockfiles changed from the reviewed checkout.')
    args = parser.parse_args()
    try:
        report = inventory(args.root)
        drift = []
        if args.baseline:
            baseline = inventory(args.baseline)
            drift = [name for name in LOCKS if report['locks'][name] != baseline['locks'][name]]
            report['requires_review'] = drift
        print(json.dumps(report, sort_keys=True, indent=2))
        return 1 if drift else 0
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        print('Dependency inventory failed. Check lockfile completeness, source and integrity.', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
