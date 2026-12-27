"""Bind two observation files to one deployment. Offline, grants no approvals."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile

from release_set import checksum, parse, read, require


STEPS = ('open1', 'seal1', 'open2', 'seal2', 'check')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def identity(args):
    require(args.inventory.is_file(), 'Missing inventory')
    raw = args.inventory.read_bytes()
    require(not args.inventory.is_symlink() and digest(raw) == args.digest,
            'Inventory differs from independent review')
    inventory = parse(raw)
    receipt = sys.stdin.buffer.read(8193)
    require(len(receipt) <= 8192, 'Unexpected active comparison')
    active = parse(receipt)
    pid = active['backend_pid']
    require(type(pid) is int and pid > 0 and active['source'] == inventory['source']
            and type(active['protocol']) is type(inventory['protocol'])
            and active['protocol'] == inventory['protocol']
            and active['backend_sha256'] == inventory['files']['bin/covex-backend'],
            'Active comparison differs from inventory')
    ledger = read(args.ledger)
    require(checksum(args.ledger.parent/'manifest.json') == args.candidate == ledger['candidate'],
            'Candidate differs from the frozen manifest')
    return pid, ledger['records']


def header(state, index):
    previous = state['passes'][0]['sha256'] if index else 'none'
    return (f"Covex rollout {state['generation']} LIVE{index + 1}\n"
            f"Candidate {state['identity']['candidate']}\n"
            f"Inventory {state['identity']['inventory']}\n"
            f"Previous {previous}\nObservation {state['passes'][index]['nonce']}\n\n")


def report(root, state, index, row):
    name = row['proof']
    require(name.startswith('evidence/') and '..' not in Path(name).parts and '\\' not in name,
            'Use a local evidence file')
    path = root
    for part in Path(name).parts:
        path /= part
        require(not path.is_symlink(), 'Evidence links are not allowed')
    require(path.is_file() and path.stat().st_size <= 8 * 1024 * 1024, 'Invalid report')
    raw = path.read_bytes()
    sha = digest(raw)
    require(sha == row['sha256'] and row['candidate'] == state['identity']['candidate'],
            'Report differs from ledger')
    text = raw.decode('utf-8')
    prefix = header(state, index)
    body = text[len(prefix):].strip()
    require(text.startswith(prefix) and body and 'Covex rollout ' not in body,
            'Missing or stale observation')
    return sha, body


def advance(args, state):
    step = state['step']
    require(type(step) is int and 0 <= step < len(STEPS) and args.action == STEPS[step]
            and len(state['passes']) == (step + 1) // 2, 'Unexpected observation order')
    require(state['identity'] == dict(candidate=args.candidate, inventory=args.digest),
            'Target differs from switch intent')
    pid, rows = identity(args)
    if step == 0:
        state['pid'] = pid
    require(state['pid'] == pid, 'Running process changed')
    bodies = set()
    for i, item in enumerate(state['passes']):
        row = rows[f'LIVE{i + 1}']
        sealed = i < step // 2
        # A seal captures bytes only. Every earlier result must still pass.
        require(row['status'] == 'PASS' or (not sealed and row['status'] == 'RUNNING'),
                'A completed observation must have a passing ledger outcome')
        sha, body = report(args.ledger.parent, state, i, row)
        require((not sealed or item['sha256'] == sha) and body not in bodies,
                'Replaced or repeated observation')
        bodies.add(body)
        item['sha256'] = sha
    if args.action == 'check':
        return 'Both files match this rollout. Coverage and approval checks remain separate.'
    state['step'] += 1
    if args.action.startswith('open'):
        index = len(state['passes'])
        for key in ('LIVE1', 'LIVE2')[index:]:
            require(rows[key]['status'] == 'OPEN' and not rows[key]['proof']
                    and not rows[key]['sha256'], 'Reopen pending observation rows')
        state['passes'].append(dict(nonce=secrets.token_hex(32)))
        return header(state, index)
    return state['passes'][-1]['sha256']


def run(args):
    # This serializes the small state transitions only. The operator must also
    # hold the deployment lock across pointer checks, comparisons and changes.
    directory = args.state_dir
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o077,
                'Use a private state directory owned by the operator')
        fcntl.flock(fd, fcntl.LOCK_EX)
        path = directory/'covex-rollout-observations.json'
        if args.action == 'begin' and args.generation == 'initial':
            require(not any(directory.iterdir()), 'Initialize only an empty directory')
        else:
            state = read(path)
            require(re.fullmatch('[a-f0-9]{64}', args.generation)
                    and state['generation'] == args.generation, 'Stale deployment owner')
        if args.action == 'begin':
            output = secrets.token_hex(32)
            require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (args.candidate, args.digest)),
                    'Use reviewed SHA-256 digests')
            target = dict(candidate=args.candidate, inventory=args.digest)
            state = dict(generation=output, identity=target, step=0, passes=[])
        else:
            output = advance(args, state)
            if args.action == 'check':
                return output
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            tmp.write(json.dumps(state, sort_keys=True).encode())
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, path)
        os.fsync(fd)
        return output
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--generation', required=True)
    parser.add_argument('--digest', required=True)
    parser.add_argument('--candidate', required=True)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('begin')
    for action in STEPS:
        command = commands.add_parser(action)
        command.add_argument('--ledger', type=Path, required=True)
        command.add_argument('--inventory', type=Path, required=True)
    result = run(parser.parse_args())
    print(result, end='' if result.endswith('\n') else '\n')


if __name__ == '__main__':
    try:
        main()
    except (OSError, KeyError, TypeError, IndexError, ValueError, AttributeError) as error:
        sys.exit('Rollout observation refused (' + type(error).__name__ + ').')
