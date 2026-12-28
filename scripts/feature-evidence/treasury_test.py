"""Isolated Treasury cross-checks. A failed result reopens the route regardless of packet counts."""
import json
from pathlib import Path
import subprocess
import sys

from check import digest, encode, require, unique
from reading import PROBE
from studio import manifest


def run(bundle):
    before = manifest(bundle)
    print('Artifact SHA-256', digest(encode(before)), flush=True)
    raw = subprocess.check_output(['node', PROBE, bundle, '--treasury-boundaries'], timeout=100)
    actual = json.loads(raw, object_pairs_hook=unique)
    require(manifest(bundle) == before, 'build changed during checks')
    good = '123.45678901 KAS'
    expected = {
        'large': ('90,071,992.54740993 KAS', '300.00000001 KAS'),
        'wrongAddress': ('Unavailable', '300.00000001 KAS'),
        'wrongNetwork': ('Unavailable', '300.00000001 KAS'),
        'fractional': ('Unavailable', '300.00000001 KAS'),
        'failedStats': (good, 'Unavailable'),
        'foreignStats': (good, 'Unavailable'),
        'exact': (good, '90,071,992.54740993 KAS'),
    }
    require(actual.keys() == expected.keys(), 'missing treasury controls')
    failures = []
    for case, values in expected.items():
        row = actual[case]
        require(row['accepted'] is None and all(row[k] == 0 for k in ('writes','walletRequests','foreignReads','dialogs')),
                'unexpected interaction')
        amounts = (row['balance'], row['inflow'])
        print(case, 'expected', values, 'measured', amounts)
        expected_payment = '90,071,992.54740993 KAS' if case == 'exact' else '200.00000001 KAS'
        if amounts != values or row['amount'] != expected_payment or row['receipt'] != 'bc'*32 or not row['link']:
            failures.append(case)
    require(not failures, 'Treasury readings failed for '+', '.join(failures))


if __name__ == '__main__':
    run(Path(sys.argv[1]).resolve(strict=True))
