"""Reconcile a reviewed Git tree with a separately observed canonical revision.

Reads an isolated, complete object database. Does not fetch, switch branches,
execute repository content, infer approvals or authorize promotion.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

from release_set import parse, require, REPOS


def git(repo, *args, ancestry=False):
    env = dict(PATH=os.environ['PATH'], GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
               GIT_TERMINAL_PROMPT='0', GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0')
    result = subprocess.run(['git', '--no-replace-objects', '-C', str(repo), *args],
                            env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    if ancestry and result.returncode == 1:
        return False
    require(result.returncode == 0, 'Git object or ancestry unavailable')
    return True if ancestry else result.stdout


def ancestry(repo, base, head):
    return git(repo, 'merge-base', '--is-ancestor', base, head, ancestry=True)


def entries(repo, revision):
    require(isinstance(revision, str) and re.fullmatch('[a-f0-9]{40}', revision),
            'Expected an exact GitHub revision')
    require(git(repo, 'cat-file', '-t', revision) == b'commit\n', 'Expected a commit')
    tree = git(repo, 'rev-parse', revision+'^{tree}').decode('ascii').strip()
    rows = {}
    for item in git(repo, 'ls-tree', '-r', '-z', '--full-tree', tree).split(b'\0'):
        if not item:
            continue
        metadata, raw_path = item.split(b'\t', 1)
        path = raw_path.decode('utf-8')
        require(path not in rows, 'Duplicate tree path')
        rows[path] = metadata.decode('ascii')
    require(rows, 'Empty release tree')
    return tree, rows


def review(repo, name, base, head):
    require(name in REPOS, 'Unexpected repository')
    require(git(repo, 'rev-parse', '--is-shallow-repository') == b'false\n', 'Use complete history')
    require(not (Path(repo)/'info/grafts').exists() and not (Path(repo)/'.git/info/grafts').exists(),
            'Unexpected grafts')
    _, before = entries(repo, base)
    tree, after = entries(repo, head)
    require(ancestry(repo, base, head), 'Reviewed base ancestry is missing')
    return dict(repository='CovexStudio/'+name, branch='main', base=base, head=head, tree=tree,
                workflows={p:after[p] for p in after if p.startswith('.github/')},
                changes={p:after.get(p) for p in sorted(before.keys() | after.keys())
                         if before.get(p) != after.get(p)})


def compare(repo, name, policy, base, actual):
    require(isinstance(policy, dict) and policy.get('repository') == 'CovexStudio/'+name,
            'Reviewed repository mismatch')
    require(policy.get('base') == base, 'Canonical base changed since review')
    head = policy.get('head')
    require(review(repo, name, base, head) == policy, 'Source differs from recorded review')
    actual_tree, observed = entries(repo, actual)
    require(ancestry(repo, base, actual), 'Canonical ancestry missing')
    if actual_tree != policy['tree']:
        _, intended = entries(repo, head)
        _, original = entries(repo, base)
        differences = []
        for path in sorted(intended.keys() | observed.keys()):
            if intended.get(path) == observed.get(path):
                continue
            if path.startswith('.github/'):
                reason = 'workflow or repository policy changed'
            elif path in policy['changes'] and observed.get(path) == original.get(path):
                reason = 'missing change'
            else:
                reason = 'unexpected change'
            differences.append(reason+' '+json.dumps(path))
        raise ValueError('Canonical tree mismatch. '+' | '.join(differences))
    return dict(repository=policy['repository'], branch='main', revision=actual, tree=actual_tree,
                containsReviewedHead=ancestry(repo, head, actual), reviewedHead=head,
                changedPaths=len(policy['changes']), releaseEligible=False)


def pinned(path, digest):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 16*1024*1024,
            'Missing or invalid review record')
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, 'Reviewed digest mismatch')
    return parse(raw)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('repository', choices=REPOS)
    cli.add_argument('checkout', type=Path)
    cli.add_argument('base')
    commands = cli.add_subparsers(dest='operation', required=True)
    commands.add_parser('inventory').add_argument('head')
    verify = commands.add_parser('compare')
    verify.add_argument('canonical')
    verify.add_argument('record', type=Path)
    verify.add_argument('digest')
    args = cli.parse_args()
    try:
        if args.operation == 'inventory':
            record = review(args.checkout, args.repository, args.base, args.head)
        else:
            record = compare(args.checkout, args.repository, pinned(args.record, args.digest),
                             args.base, args.canonical)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        cli.error(str(error))
    print(json.dumps(record, sort_keys=True, indent=2))


if __name__ == '__main__':
    main()
