#!/usr/bin/env bash
# Grade both workspaces. Exit 1 for actionable findings, 2 for incomplete evidence.
# Run the tool in an isolated directory so no repository audit.toml can
# pre-filter engine findings or suppress the raw SQL driver evidence.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
if ! command -v cargo-audit >/dev/null || ! python3 -c 'import tomllib' 2>/dev/null; then
  echo "CANNOT VERIFY: install cargo-audit and Python 3.11 or newer."
  exit 2
fi
python3 - "$@" <<'PY'
import copy
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import tomllib

# Reviewed 2026-12-27. The SQLx umbrella locks these optional dependencies.
# Their specific alerts can be classed as lock-only only after the independent
# normal, deployment and all-target graph guards. Never extend this to the engine.
# https://rustsec.org/advisories/RUSTSEC-2026-0459.html
# https://rustsec.org/advisories/RUSTSEC-2023-0071.html
SQL_LOCK_ONLY = {
    ('RUSTSEC-2026-0459', 'libsqlite3-sys', '0.30.1'),
    ('RUSTSEC-2023-0071', 'rsa', '0.9.10'),
}
BACKEND = Path('backend').resolve()
ENGINE = BACKEND / 'toccata-engine'
DB = Path(os.environ.get('CARGO_HOME', Path.home() / '.cargo')).resolve() / 'advisory-db'
SELFTEST = sys.argv[1:] == ['--selftest']
PIN = os.environ.get('COVEX_RUSTSEC_OFFLINE_COMMIT')
RUSTSEC = 'https://github.com/RustSec/advisory-db.git'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def inputs():
    files = [root / name for root in (BACKEND, ENGINE) for name in ('Cargo.toml', 'Cargo.lock')]
    config = BACKEND / '.cargo/audit.toml'
    documented = tomllib.loads(config.read_text(encoding='utf-8'))
    require(documented == {'advisories': {'ignore': ['RUSTSEC-2023-0071']}},
            'review changed backend advisory policy')
    files.append(config)
    return {f: hashlib.sha256(f.read_bytes()).hexdigest() for f in files}


def validate(report, count, status):
    db_count = report['database']['advisory-count']
    require(type(db_count) is int and db_count > 0, 'empty advisory database')
    require(report['lockfile']['dependency-count'] == count > 0, 'wrong dependency count')
    settings = report['settings']
    require(settings['ignore'] == settings['target_arch'] == settings['target_os'] == []
            and settings['severity'] is None
            and {'unmaintained', 'unsound', 'notice'} <= set(settings['informational_warnings']),
            'audit was filtered')
    result = report['vulnerabilities']
    items = result['list']
    require(isinstance(items, list) and type(result['count']) is int and len(items) == result['count']
            and result['found'] is bool(items) and status == int(bool(items)),
            'inconsistent raw audit or failed command')
    require(isinstance(report['warnings'], dict), 'missing audit warnings')
    return items


# cargo-audit can return null commit/time metadata. In an isolated run, bind
# every input blob to the independently supplied revision, including entries
# Git's index marks assume-unchanged. Never update the shared checkout.
def local_git(root, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', GIT_ALLOW_PROTOCOL='file',
               GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0')
    return subprocess.check_output(
        ['git', '--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false',
         '-c', 'core.hooksPath=' + os.devnull, '-C', root, *args], env=env, text=True).rstrip('\n')


def fresh(timestamp):
    require(0 < timestamp <= time.time() <= timestamp + 86400,
            'advisory commit is in the future or older than 24 hours')


def pinned_checkout(root, pin, origin):
    require(re.fullmatch('[a-f0-9]{40}', pin), 'expected a trusted full RustSec commit')
    require(root.is_dir() and not root.is_symlink() and (root / '.git').is_dir()
            and not (root / '.git').is_symlink(), 'missing advisory database checkout')
    require(local_git(root, 'config', '--local', '--get-all', 'remote.origin.url') == origin,
            'unexpected advisory origin')
    require(local_git(root, 'rev-parse', '--verify', 'HEAD') == pin, 'wrong advisory revision')
    timestamp = int(local_git(root, 'show', '-s', '--format=%ct', pin))
    fresh(timestamp)
    require(not local_git(root, 'status', '--porcelain', '--ignored', '--untracked-files=all'),
            'advisory database contains local edits')
    entries = local_git(root, 'ls-tree', '-rz', pin).split('\0')
    require(len(entries) > 1 and entries.pop() == '', 'empty advisory tree')
    for entry in entries:
        metadata, name = entry.split('\t', 1)
        mode, kind, expected = metadata.split()
        path = root / name
        require(mode in ('100644', '100755') and kind == 'blob' and path.is_file()
                and not path.is_symlink(), 'unsupported advisory tree entry')
        data = path.read_bytes()
        header = f'blob {len(data)}\0'.encode()
        require(hashlib.sha1(header + data, usedforsecurity=False).hexdigest() == expected,
                'advisory file differs from pinned blob')
    return timestamp


def bound_metadata(database, revision, timestamp):
    # Some versions leave both fields null even when given a Git checkout.
    require('last-commit' in database and 'last-updated' in database, 'incomplete advisory report metadata')
    require(database['last-commit'] in (None, revision), 'wrong advisory report revision')
    updated = database['last-updated']
    if updated is not None:
        date = datetime.fromisoformat(updated)
        require(date.tzinfo is not None and date.timestamp() == timestamp,
                'wrong advisory report timestamp')


def proof_controls(root, timestamp):
    def rejected(check, *args):
        try:
            check(*args)
        except ValueError:
            return
        raise ValueError(f'negative control failed for {check.__name__}')

    rejected(fresh, int(time.time()) - 86401)
    rejected(fresh, int(time.time()) + 3600)
    rejected(pinned_checkout, root, PIN[:12], str(DB))
    rejected(pinned_checkout, root, '0' * 40, str(DB))
    rejected(pinned_checkout, root, PIN, 'wrong origin')
    rejected(bound_metadata, {}, PIN, timestamp)
    rejected(bound_metadata, {'last-commit': '0' * 40, 'last-updated': None}, PIN, timestamp)
    rejected(bound_metadata, {'last-commit': PIN, 'last-updated': '2000-01-01T00:00:00Z'}, PIN, timestamp)
    with tempfile.NamedTemporaryFile(dir=root):
        rejected(pinned_checkout, root, PIN, str(DB))
    print('Rejected stale and future timestamps, wrong checkout, report drift and extra files.')


def check_db():
    # Require the CLI's normal fetch and freshness policy. Some releases
    # emit null update metadata, so record the actual checkout as well.
    def git(*args):
        return subprocess.check_output(['git', '--no-optional-locks', '-C', DB, *args], text=True).strip()
    require((DB / '.git').exists(), 'advisory database checkout missing')
    commit = git('rev-parse', '--verify', 'HEAD')
    timestamp = int(git('log', '-1', '--format=%ct'))
    require(0 < timestamp <= time.time(), 'invalid advisory database timestamp')
    require(not git('status', '--porcelain'), 'advisory database contains local edits')
    print(f'Advisory database {commit}, committed {time.strftime("%FT%TZ", time.gmtime(timestamp))}')
    return commit


def audit(root, scratch, database):
    lock = root / 'Cargo.lock'
    packages = tomllib.loads(lock.read_text(encoding='utf-8'))['package']
    command = ['cargo', 'audit', '--db', database, '--file', lock, '--json']
    if PIN is not None:
        command.append('--no-fetch')
    result = subprocess.run(command, cwd=scratch, capture_output=True, text=True)
    if result.stderr:
        print(result.stderr, file=sys.stderr, end='')
        require(not re.search(r'error:|failed to fetch|couldn.t fetch|unable to update|failed to update|stale database|database.*(stale|too old|out of date)',
                              result.stderr, re.I), 'audit diagnostic requires investigation')
    report = json.loads(result.stdout)
    items = validate(report, len(packages), result.returncode)
    if PIN is None:
        revision = check_db()
    else:
        revision = PIN
        timestamp = pinned_checkout(database, PIN, str(DB))
        bound_metadata(report['database'], revision, timestamp)
        print(f'Pinned RustSec {revision}, committed {time.strftime("%FT%TZ", time.gmtime(timestamp))}, '
              f"{report['database']['advisory-count']} advisories")
        print('Lock SHA-256', hashlib.sha256(lock.read_bytes()).hexdigest())
    print(f'{root.name}: unfiltered audit of {len(packages)} dependencies, {len(items)} findings')

    def identity(p):
        return tuple(p.get(field) for field in ('name', 'version', 'source', 'checksum'))

    locked = {identity(package) for package in packages}
    for kind, group in report['warnings'].items():
        require(isinstance(group, list), 'invalid warnings group')
        for warning in group:
            package = warning['package']
            require(identity(package) in locked, 'warning package differs from lock')
            advisory = warning.get('advisory') or {}
            print('WARNING', kind, package['name'], package['version'], advisory.get('id', ''), advisory.get('title', ''))
    findings = set()
    for item in items:
        advisory, package = item['advisory'], item['package']
        key = (advisory['id'], package['name'], package['version'])
        require(advisory['package'] == package['name'] and identity(package) in locked,
                'package differs from lock')
        if key in SQL_LOCK_ONLY and root == BACKEND:
            require(package['source'] == 'registry+https://github.com/rust-lang/crates.io-index',
                    'lock-only dependency changed source')
        print('FINDING', *key, advisory['title'])
        findings.add(key)
    require(len(findings) == len(items), 'duplicate audit findings')
    if SELFTEST:
        for section, field, value in [('database', 'advisory-count', 0), ('lockfile', 'dependency-count', 0),
                                      ('settings', 'ignore', ['probe']), ('settings', 'informational_warnings', []),
                                      ('vulnerabilities', 'count', -1)]:
            probe = copy.deepcopy(report)
            probe[section][field] = value
            try:
                validate(probe, len(packages), result.returncode)
            except ValueError:
                continue
            raise ValueError(f'negative control failed for {field}')
    return findings, (revision, report['database']['advisory-count'])


def actionable(root, findings):
    return findings - SQL_LOCK_ONLY if root == BACKEND else findings


def main():
    require(not sys.argv[1:] or SELFTEST, 'unsupported audit argument')
    if PIN is not None:
        require(os.environ.get('CARGO_NET_OFFLINE') == 'true', 'pinned review requires CARGO_NET_OFFLINE=true')
        timestamp = pinned_checkout(DB, PIN, RUSTSEC)
    before = inputs()
    guard = subprocess.run(['bash', 'scripts/check-no-mysql.sh'])
    if guard.returncode:
        return 1 if guard.returncode == 1 else 2
    # The engine is a separate workspace. Validate its own manifest and lock
    # before cargo-audit can consume an obsolete or unrelated lockfile.
    tree = subprocess.check_output(['cargo', 'tree', '--locked', '--all-features', '--target',
                                    'x86_64-unknown-linux-gnu', '--prefix', 'none', '--format', '{p}'],
                                   cwd=ENGINE, text=True)
    require(tree.startswith('covex-toccata-engine v'), 'missing engine dependency graph')
    with tempfile.TemporaryDirectory() as scratch:
        database = DB
        if PIN is not None:
            database = Path(scratch) / 'rustsec'
            local_git(scratch, 'clone', '--quiet', '--local', '--shared', '--no-tags', '--', DB, database)
            if SELFTEST:
                proof_controls(database, timestamp)
            pinned_checkout(database, PIN, str(DB))
        backend, db1 = audit(BACKEND, scratch, database)
        engine, db2 = audit(ENGINE, scratch, database)
    if PIN is not None:
        pinned_checkout(DB, PIN, RUSTSEC)
    require(before == inputs() and db1 == db2, 'dependencies or advisory database changed during review')
    for item in sorted(backend & SQL_LOCK_ONLY):
        print('BACKEND LOCK ONLY (absent from checked graphs)', *item)
    if SELFTEST:
        require(SQL_LOCK_ONLY <= backend, 'expected both known raw driver alerts, review the lock-only policy')
        other = {(advisory, package, 'other') for advisory, package, _ in SQL_LOCK_ONLY}
        require(actionable(ENGINE, SQL_LOCK_ONLY) == SQL_LOCK_ONLY and actionable(BACKEND, other) == other,
                'lock-only classification escaped backend package scope')
        print('Both lock-only alerts observed in a failing unfiltered audit. Invalid report controls rejected.')
    if actionable(ENGINE, engine) or actionable(BACKEND, backend):
        print('CARGO AUDIT GATE: FAIL (review the findings above)')
        return 1
    print('CARGO AUDIT GATE: PASS (both locks graded, no engine exceptions)')
    return 0


try:
    sys.exit(main())
except (ValueError, KeyError, TypeError, AttributeError, OSError, subprocess.SubprocessError) as error:
    print('CANNOT VERIFY:', error, file=sys.stderr)
    sys.exit(2)
PY
