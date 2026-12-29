"""Read-only comparison of a paired Linux deployment against a verified staged release."""
import argparse
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import release_set as gate


def property_value(unit, prop):
    return subprocess.check_output(
        ['systemctl', 'show', unit, '--property='+prop, '--value'],
        text=True, timeout=5).strip()


def service():
    gate.require(property_value('covex-autodeploy.timer', 'UnitFileState') in ('disabled', 'masked')
                 and property_value('covex-autodeploy.timer', 'ActiveState') == 'inactive'
                 and property_value('covex-autodeploy.service', 'ActiveState') == 'inactive',
                 'Check the single-source deployment path')
    pid = int(property_value('covex-backend.service', 'MainPID'))
    gate.require(pid > 1 and property_value('covex-backend.service', 'ActiveState') == 'active',
                 'Expected one active backend')
    return pid, Path('/proc')/str(pid)/'exe'


def status():
    # Fixed read-only loopback endpoint. Do not use environment proxies or follow redirects.
    conn = http.client.HTTPConnection('127.0.0.1', 3006, timeout=8)
    try:
        conn.request('GET', '/status', headers={'Accept': 'application/json'})
        response = conn.getresponse()
        gate.require(response.status == 200 and response.headers.get_content_type() == 'application/json',
                     'Unexpected local status response')
        raw = response.read(1048577)
        gate.require(len(raw) <= 1048576, 'Oversized status response')
        return gate.parse(raw)
    finally:
        conn.close()


def observe(record, profile, site, wallet):
    def identity():
        pid, exe = service()
        state = exe.stat()
        image = (state.st_dev, state.st_ino, state.st_size, state.st_mtime_ns, state.st_ctime_ns)
        return pid, exe, image, site.resolve(strict=True), wallet.resolve(strict=True)

    def generation(root):
        # A pointer can stay put while a deploy edits the files underneath.
        # Compare change times too, including replacements of equal size.
        result = {}
        for path in (root, *root.rglob('*')):
            state = path.lstat()
            result[path] = (state.st_dev, state.st_ino, state.st_size, state.st_ctime_ns)
        return result

    before = identity()
    pid, exe, _, site_root, wallet_root = before
    first = (generation(site_root), generation(wallet_root))
    started = time.monotonic()
    sample = status()
    gate.compare_running(record, profile, site_root, wallet_root, exe, sample)
    gate.require(first == (generation(site_root), generation(wallet_root)),
                 'Active files changed during verification')
    gate.require(before == identity(), 'Service or web roots changed during verification')
    gate.compare_status(record, profile, sample, int(time.monotonic() - started))
    return dict(backend_pid=pid, source=record['source'], protocol=record['protocol'],
                backend_sha256=record['files']['bin/covex-backend'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('stage', 'manifest', 'checks', 'site', 'wallet'):
        parser.add_argument('--'+name, type=Path, required=True)
    parser.add_argument('--digest', required=True)
    args = parser.parse_args()
    gate.require(args.site.is_absolute() and args.wallet.is_absolute(), 'Use active absolute web roots')
    record, review = gate.verify(args.stage, args.manifest, args.digest, gate.read(args.checks),
        pair_file=Path(os.environ.get('COVEX_RUNTIME_PAIR_FILE', '').strip()),
        pair_sha256=os.environ.get('COVEX_RUNTIME_PAIR_SHA256'),
        policy_file=Path(os.environ.get('COVEX_CI_POLICY_FILE', '').strip()),
        policy_sha256=os.environ.get('COVEX_CI_POLICY_SHA256'))
    print(json.dumps(observe(record, review, args.site, args.wallet), sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, AttributeError,
            subprocess.SubprocessError, http.client.HTTPException) as error:
        # Keep raw status responses and private deployment paths out of reports.
        sys.exit('Active release could not be verified ('+type(error).__name__+').')
