"""Print a bounded, allow-listed operator summary from two local observations."""
import argparse
import json
from pathlib import Path
import re
import shutil
import sys
import time

COUNTERS = ('compile_slots', 'compile_active', 'compile_waiting', 'compile_refused_total',
            'compile_unavailable_total', 'relay_unknown_total')
QUEUE = ('worker_backlog', 'reconcile_required', 'oldest_pending_seconds')


def require(flag):
    if not flag:
        raise ValueError('invalid observation')


def unique(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result))
    return result


def read(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 256 * 1024)
    return json.loads(path.read_bytes(), object_pairs_hook=unique)


def count(source, key):
    value = source[key]
    require(type(value) is int and 0 <= value <= 2**64 - 1)
    return value


def report(status, outbox, commit, now, disk):
    require(re.fullmatch('[a-f0-9]{40}', commit) and commit != '0'*40)
    require(status['network'] == 'mainnet')
    sync = status['node_sync']['mainnet']
    counters = status['operations']
    ages = [now - count(sample, 'observed_at') for sample in (counters, outbox)]
    require(all(0 <= age < 180 for age in ages))
    lag = count(sync, 'behind_daa')
    tip_age = count(sync, 'tip_unchanged_secs') + ages[0]
    last_ok = count(sync, 'last_ok_age_secs') + ages[0]
    tip = count(sync, 'tip_daa')
    scanned = count(sync, 'scanned_daa')
    scan_age = count(sync, 'scanned_unchanged_secs') + ages[0]
    live = (status['status'] == 'ok' and status['node_connected'] is True
            and status['submit_ready'] is True and sync['chain_ready'] is True
            and sync['submit_policy'] == 'covex.chain-observation.v1'
            and sync['last_error'] == '' and sync['stall_reason'] == ''
            and sync['connected'] is True and sync['stalled'] is False
            and sync['submit_ready'] is True and 0 < scanned <= tip and lag == tip - scanned
            and tip_age <= 600 and last_ok < 180 and lag <= 20_000
            and (lag <= 2_000 or scan_age <= 300))
    same_commit = status['git_commit_full'] == commit
    metrics = {k: count(counters, k) for k in COUNTERS}
    metrics.update({k: count(outbox, k) for k in QUEUE})
    require(metrics['compile_slots'] > 0 and metrics['compile_active'] <= metrics['compile_slots']
            and metrics['compile_waiting'] <= 2 * metrics['compile_slots']
            and metrics['reconcile_required'] <= metrics['worker_backlog'])
    # The outbox and the node may have been sampled at different times.
    if metrics['worker_backlog']:
        metrics['oldest_pending_seconds'] += ages[1]
    require(0 <= disk.free <= disk.total and disk.total > 0)
    free_pct = 100 * disk.free // disk.total
    alerts = []
    if not live:
        alerts.append('CHAIN_FRESHNESS')
    if not same_commit:
        alerts.append('RELEASE_MISMATCH')
    if free_pct < 20:
        alerts.append('DISK_HEADROOM')
    if metrics['compile_waiting'] == 2 * metrics['compile_slots']:
        alerts.append('COMPILER_QUEUE_FULL')
    if metrics['reconcile_required'] or metrics['oldest_pending_seconds'] >= 900:
        alerts.append('RECONCILIATION')
    return {'version':1, 'observed_at':now, 'sample_age_seconds':max(ages),
            'chain_last_ok_seconds':last_ok, 'tip_unchanged_seconds':tip_age, 'lag_daa':lag,
            'commit_matches':same_commit, 'free_percent':free_pct,
            'free_bytes':disk.free, 'metrics':metrics, 'alerts':alerts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--status', type=Path, required=True)
    parser.add_argument('--outbox', type=Path, required=True)
    parser.add_argument('--expected-commit', required=True)
    parser.add_argument('--volume', type=Path, required=True)
    args = parser.parse_args()
    try:
        summary = report(read(args.status), read(args.outbox), args.expected_commit,
                         int(time.time()), shutil.disk_usage(args.volume))
    except (OSError, KeyError, TypeError, ValueError, RecursionError):
        print('Cannot verify current operator measurements.', file=sys.stderr)
        return 2
    print(json.dumps(summary, sort_keys=True))
    return int(bool(summary['alerts']))


if __name__ == '__main__':
    sys.exit(main())
