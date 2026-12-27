"""Read-only validation of staged release bytes and separately recorded CI results."""
import argparse
import hashlib
import json
import mmap
import os
import time
import re
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

REPOS = ('Covex', 'Covex-Wallet', 'covex-recovery')
CHECKS = {'Covex': {'Authoring and exchange'}, 'Covex-Wallet': {'Wallet navigation'}}
SHELL = ('index.html', 'style.css', 'app.js', 'manifest.webmanifest')
RUNTIME_FILES = {'engine_sha256': 'toccata-exec', 'replay_sha256': 'toccata-replay2',
                 'joined_sha256': 'toccata-joined', 'meter_sha256': 'toccata-meter',
                 'compiler_sha256': 'silverc', 'relay_sha256': 'covex-submit-tx'}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def checksum(path):
    require(path.is_file() and not path.is_symlink(), 'Expected a regular release file')
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def parse(raw):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), 'Duplicate JSON field')
        return obj
    return json.loads(raw, object_pairs_hook=unique)


def read(path):
    require(path.is_file() and not path.is_symlink(), 'Missing metadata')
    return parse(path.read_bytes())


def inventory(root):
    require(root.is_dir() and not root.is_symlink(), 'Use a real staging directory')
    files = {}
    for entry in sorted(root.rglob('*')):
        require(not entry.is_symlink(), 'Links are unsafe in a staged release')
        if entry.is_dir():
            continue
        name = entry.relative_to(root).as_posix()
        require(not any(c in name for c in '\n\r\\') and
                not any(p in {'.git', '.env'} or p.startswith('.env.') for p in entry.parts),
                'Unexpected file in staged release')
        files[name] = checksum(entry)
    require(files, 'Empty release directory')
    return files


class Shell(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.tags = []
        self.feed(path.read_text(encoding='utf-8'))
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag in ('meta', 'link', 'script'):
            require(len(attrs) == len(dict(attrs)), 'Roadmap ambiguous tag')
            self.tags.append((tag, dict(attrs)))

    def one(self, tag, field, **where):
        matches = [a.get(field) for kind, a in self.tags
                   if kind == tag and all(a.get(k) == v for k, v in where.items())]
        require(len(matches) == 1 and matches[0], 'Roadmap missing or duplicate '+str(where))
        return matches[0]


def check_roadmap(site, files):
    required = set()

    def asset(name):
        require('site/'+name in files and (site/name).stat().st_size, 'Roadmap missing '+name)
        required.add(name)
        return site/name

    root = Shell(asset('index.html'))
    route = Shell(asset('roadmap/index.html'))
    origin = 'https://covex.studio'
    url = origin+'/roadmap'
    require(route.one('link', 'href', rel='canonical') == route.one('meta', 'content', property='og:url') == url
            and route.one('meta', 'content', name='robots') == 'index, follow', 'Roadmap URL or indexing')
    title = route.one('meta', 'content', property='og:title')
    require('Roadmap' in title and title == route.one('meta', 'content', name='twitter:title'),
            'Roadmap social title')
    image = route.one('meta', 'content', property='og:image')
    require(image == route.one('meta', 'content', name='twitter:image') and
            re.fullmatch(re.escape(origin)+r'/og/[\w/-]+\.png', image), 'Roadmap social image')
    asset(image[len(origin)+1:])
    try:
        locations = ET.parse(asset('sitemap.xml')).findall('.//{*}url/{*}loc')
    except ET.ParseError as exc:
        raise ValueError('Roadmap invalid sitemap') from exc
    require(sum(entry.text == url for entry in locations) == 1, 'Roadmap sitemap entry')

    entry = route.one('script', 'src', type='module')
    require(re.fullmatch(r'/assets/index-[\w-]+\.js', entry) and
            entry == root.one('script', 'src', type='module'), 'Roadmap stale entry')
    bundle = asset(entry[1:]).read_text(encoding='utf-8')
    # The staging directory can retain chunks for older open tabs. Follow
    # only the current entry and its public content import.
    for suffix in ('js', 'css'):
        paths = [a.get('href', '') for tag, a in route.tags if tag == 'link' and
                 'data-route-entry' in a and a.get('href', '').endswith('.'+suffix)]
        require(len(paths) == 1 and re.fullmatch(r'/assets/Roadmap-[\w-]+\.'+suffix, paths[0]) and
                paths[0][1:] in bundle, 'Roadmap stale '+suffix+' chunk')
        path = asset(paths[0][1:])
        if suffix == 'js':
            content = set(re.findall(r'''["'`]\./(roadmap-[\w-]+\.js)["'`]''', path.read_text(encoding='utf-8')))
            require(len(content) == 1, 'Roadmap content reference')
            asset('assets/'+content.pop())
    return required


# Public lookup files are published independently of the application checkout.
# Pin the existing public releases, including any explicitly unverified history.
# A registry change requires its own source and compiler review.
ARCHIVE = Path(__file__).with_name('contract-archive.sha256')


def contract_files():
    require(ARCHIVE.is_file() and not ARCHIVE.is_symlink(), 'Contract archive pins missing')
    expected = {}
    for line in ARCHIVE.read_text(encoding='ascii').splitlines():
        match = re.fullmatch(
            r'([a-f0-9]{64})  (covenant-spec/[a-z0-9_]+\.json|'
            r'covenant-src/(?:manifest\.json|(?:v/[a-f0-9]{64}|[a-z0-9_]+)\.sil))', line)
        require(match and match[2] not in expected, 'Contract archive pin malformed or repeated')
        if match[2].startswith('covenant-src/v/'):
            require(Path(match[2]).stem == match[1], 'Contract archive version name mismatch')
        expected[match[2]] = match[1]
    require('covenant-spec/index.json' in expected and 'covenant-src/manifest.json' in expected
            and any(key.startswith('covenant-src/v/') for key in expected),
            'Contract archive pins incomplete')
    return expected


def check_contracts(files):
    actual = {name.removeprefix('site/'): digest for name,digest in files.items()
              if name.startswith(('site/covenant-src/', 'site/covenant-spec/'))}
    require(actual == contract_files(), 'Contract archive missing, changed or unexpected')


# Append-only release order. Older tabs can still reference earlier kits.
# The current checkout always requires its own final entry for promotion.
RECOVERY = Path(__file__).with_name('recovery-archives.sha256')


def recovery_archives():
    require(RECOVERY.is_file() and not RECOVERY.is_symlink(), 'Recovery archive pins missing')
    expected = {}
    for line in RECOVERY.read_text(encoding='ascii').splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (covex-recovery-[0-9]{8}(?:-r[0-9]+)?\.zip)', line)
        require(match and match[1] != '0'*64 and match[2] not in expected,
                'Recovery archive pin malformed or repeated')
        expected[match[2]] = match[1]
    require(expected, 'Recovery archive pins empty')
    return expected


def check_recovery(files):
    expected = recovery_archives()
    current = 'site/tools/'+next(reversed(expected))
    require(current in files and current+'.sha256' in files,
            'Recovery archive or checksum missing for the current download')
    for folder in ('site/tools/', 'recovery/'):
        for path, digest in files.items():
            if not path.startswith(folder+'covex-recovery-') or not path.endswith(('.zip','.zip.sha256')):
                continue
            name = path[len(folder):].removesuffix('.sha256')
            require(name in expected and files.get(folder+name) == expected[name],
                    'Recovery archive unlisted, missing or changed')
            if folder == 'site/tools/':
                require(files.get('recovery/'+name) == expected[name], 'Recovery archive mismatch')
            if path.endswith('.sha256'):
                line = (expected[name]+'  '+name+'\n').encode('ascii')
                require(digest == hashlib.sha256(line).hexdigest(), 'Recovery archive checksum mismatch')


def check_backend(binary, revision):
    # Do not execute staged programs. Check the build stamp before computing a
    # manifest for review, then require exactly the reviewed bytes at promotion.
    # This catches a stale binary. Authenticity still requires trusted build provenance.
    with binary.open('rb') as program:
        with mmap.mmap(program.fileno(), 0, access=mmap.ACCESS_READ) as image:
            prefix = b'covex-backend-source['
            pos = image.find(prefix)
            expected = prefix + revision.encode('ascii') + b']'
            require(pos >= 0 and image[pos:pos+len(expected)] == expected and
                    image.find(prefix, pos+1) < 0, 'Backend revision missing, ambiguous or stale')


def release(root, pins):
    require(set(pins) == set(REPOS) and all(isinstance(v, str) and re.fullmatch('[a-f0-9]{40}', v)
                                            and v != '0'*40 for v in pins.values()), 'Invalid source pins')
    site = root / 'site'
    wallet = root / 'wallet'
    files = inventory(root)
    require({path.split('/')[0] for path in files} == {'site', 'wallet', 'bin', 'recovery'},
            'Unexpected release components')
    for binary in ('covex-backend', 'argentc', *RUNTIME_FILES.values()):
        require('bin/'+binary in files and (root/'bin'/binary).stat().st_mode & 0o111 and
                (root/'bin'/binary).stat().st_size > 0, 'Missing executable '+binary)
    check_backend(root/'bin/covex-backend', pins['Covex'])
    main = read(site/'build-info.json')
    hosted = read(wallet/'build-info.json')
    public = read(site/'release.json')
    for build in (main, hosted, public):
        require(build.get('release') is True and build.get('dirty') is False, 'Preview or dirty build')
        require(build.get('wallet_commit') == pins['Covex-Wallet'], 'Wallet revision mismatch')
    for build in (main, hosted):
        require(build.get('commit') == pins['Covex'], 'Site revision mismatch')
        require(type(build.get('protocol_version')) is int and build['protocol_version'] > 0,
                'Invalid protocol')
    require(main['protocol_version'] == hosted['protocol_version'], 'Protocol mismatch')
    require(public.get('frontend_git') == main['commit'] and public.get('network') == 'mainnet'
            and public.get('product') == 'covex' and main.get('builtAt')
            and public.get('generated_at') == main['builtAt'], 'Release metadata mismatch')
    check_contracts(files)
    check_roadmap(site, files)
    require(files['wallet/sw.js'] == hosted['worker_sha256'], 'Stale worker')
    shell = ''.join(files['wallet/'+name]+'  '+name+'\n' for name in SHELL)
    require(hashlib.sha256(shell.encode()).hexdigest() == hosted['shell_sha256'], 'Wallet shell mismatch')
    stamp = hosted['shell_hash']
    require(re.fullmatch('[a-f0-9]{12}', stamp) and stamp in (wallet/'sw.js').read_text() and
            stamp in (wallet/'index.html').read_text(), 'Inconsistent wallet generation')
    if any(key.startswith('site/_wallet/') for key in files):
        mirror = {k.removeprefix('site/_wallet/'): v for k,v in files.items() if k.startswith('site/_wallet/')}
        direct = {k.removeprefix('wallet/'): v for k,v in files.items() if k.startswith('wallet/')}
        require(mirror == direct, 'Wallet mirror mismatch')
    check_recovery(files)
    return {'version': 1, 'source': pins, 'protocol': main['protocol_version'], 'files': files}


def names(items, reason):
    require(type(items) is list and all(type(name) is str and name and name == name.strip()
            and name.isprintable() for name in items) and len(set(items)) == len(items), reason)
    return set(items)


def reviewed_requirements(root, pins, policy_file, digest):
    # The receipt is produced after the workflows run. It cannot define its own
    # obligations. Compare it to a separately reviewed export for these heads.
    require(isinstance(policy_file, Path) and policy_file.is_absolute()
            and policy_file.is_file() and not policy_file.is_symlink()
            and not policy_file.resolve().is_relative_to(root.resolve()),
            'CI policy requires a separate absolute review file')
    with policy_file.open('rb') as stream:
        raw = stream.read(65537)
    require(0 < len(raw) <= 65536 and hashlib.sha256(raw).hexdigest() == digest,
            'CI policy differs from review')
    rules = parse(raw.decode('utf-8'))
    require(type(rules) is dict and set(rules) == set(REPOS), 'CI policy repository mismatch')
    for repo, row in rules.items():
        require(type(row) is dict and set(row) == {'head', 'required'} and row['head'] == pins[repo],
                'CI policy source mismatch')
        names(row['required'], 'CI policy has invalid workflow names')
    return rules


def verify_ci(receipt, pins, rules):
    require(type(receipt) is dict and set(receipt) == set(REPOS), 'Missing repository decision')
    for repo in REPOS:
        state = receipt[repo]
        require(state['head'] == pins[repo], 'Unexpected GitHub head for '+repo)
        require(state['protected_checks_satisfied'] is True and state['reviews_satisfied'] is True,
                'Protection or review pending for '+repo)
        checks = state['checks']
        required = names(state['required'], 'Invalid required workflows for '+repo)
        require(type(checks) is dict and (required | CHECKS.get(repo, set())) <= set(checks),
                'Missing required check for '+repo)
        require(required == set(rules[repo]['required']), 'Missing required workflow or changed CI policy for '+repo)
        names(list(checks), 'Invalid workflow name for '+repo)
        seen = set()
        for run in checks.values():
            require(run['sha'] == pins[repo] and run['conclusion'] == 'success' and
                    type(run['id']) is int and run['id'] > 0 and run['id'] not in seen,
                    'Unverified check for '+repo)
            seen.add(run['id'])


def verify_runtime(root, release_record, pair_file, reviewed_digest):
    """Compare operator-reviewed runtime inputs with the immutable staging inventory.
    Node identity, sync and active process bytes still require a separate host check.
    """
    require(isinstance(pair_file, Path) and pair_file.is_absolute()
            and pair_file.is_file() and not pair_file.is_symlink()
            and not pair_file.resolve().is_relative_to(root.resolve()),
            'Runtime pair requires a separate absolute review file')
    require(isinstance(reviewed_digest, str) and re.fullmatch('[a-f0-9]{64}', reviewed_digest)
            and reviewed_digest != '0'*64, 'Runtime pair requires the independent review digest')
    with pair_file.open('rb') as stream:
        raw = stream.read(4097)
    require(0 < len(raw) <= 4096 and hashlib.sha256(raw).hexdigest() == reviewed_digest,
            'Runtime pair file changed or exceeds its size limit')
    profile = parse(raw.decode('utf-8'))
    require(type(profile) is dict and set(profile) == {
        'schema','network','reviewed_at','expires_at','builds'
    } and profile['schema'] == 'covex.runtime-pair.v1' and profile['network'] == 'mainnet',
            'Runtime pair schema or network mismatch')
    start, end = profile['reviewed_at'], profile['expires_at']
    require(type(start) is int and type(end) is int and 0 < start <= int(time.time()) < end < 2**63,
            'Runtime pair outside its review window')
    verify_runtime_builds(release_record, profile['builds'])
    return profile


def verify_runtime_builds(release_record, builds):
    # A running service and an outdated profile could agree with each other
    # while both omit an executable or disagree with the staged release.
    require(type(builds) is dict and set(builds) == {
        'node_version','rpc_api_version','rpc_api_revision','backend_commit',*RUNTIME_FILES
    }, 'Runtime pair has incomplete or unknown build fields')
    version = builds['node_version']
    require(isinstance(version, str) and len(version) <= 64
            and re.fullmatch(r'v?[0-9]+\.[0-9]+\.[0-9]+(?:[+-][A-Za-z0-9_.+-]*)?', version)
            and all(type(builds[field]) is int and 0 <= builds[field] <= 65535
                    for field in ('rpc_api_version','rpc_api_revision')),
            'Runtime pair has invalid node or API identity')
    require(builds['backend_commit'] == release_record['source']['Covex'],
            'Runtime pair backend revision mismatch')
    for field, name in RUNTIME_FILES.items():
        digest = builds[field]
        require(isinstance(digest, str) and re.fullmatch('[a-f0-9]{64}', digest)
                and digest != '0'*64 and digest == release_record['files'].get('bin/'+name),
                'Runtime pair digest mismatch for '+name)


def compare_running(record, profile, site, wallet, executable, status):
    """Compare two resolved web roots and the active process, without invoking any binary."""
    for name, folder in (('site', site), ('wallet', wallet)):
        expected = {key[len(name)+1:]: digest for key, digest in record['files'].items()
                    if key.startswith(name+'/')}
        require(inventory(folder) == expected, 'Unexpected '+name+' contents')
    # /proc/<MainPID>/exe can refer to an unlinked, still-running image. Opening it
    # directly is essential. Resolving it first would reopen a replacement by name.
    with executable.open('rb') as stream:
        measured = hashlib.file_digest(stream, 'sha256').hexdigest()
    require(measured == record['files']['bin/covex-backend'], 'Running backend differs')
    compare_status(record, profile, status, 0)


def compare_status(record, profile, status, elapsed):
    """Match the backend observation policy, including time spent inspecting the release."""
    require(type(elapsed) is int and elapsed >= 0, 'Invalid observation duration')
    require(status['status'] == 'ok' and status['network'] == 'mainnet'
            and status['git_commit_full'] == record['source']['Covex']
            and status['submit_ready'] is True and status['node_connected'] is True,
            'Local backend identity or readiness differs')
    node = status['node_sync']['mainnet']
    require(node['connected'] is True and node['stalled'] is False
            and node['chain_ready'] is True and node['submit_ready'] is True
            and node['submit_policy'] == 'covex.chain-observation.v1',
            'Mainnet observation is unavailable or stale')
    # Keep these limits aligned with backend/src/node_status.rs. A true
    # readiness field is not sufficient if the same sample contradicts it.
    for field in ('tip_daa', 'scanned_daa', 'behind_daa', 'last_ok_age_secs',
                  'tip_unchanged_secs', 'scanned_unchanged_secs'):
        require(type(node.get(field)) is int and 0 <= node[field] < 2**64,
                'Invalid or missing chain measurement')
    gap = node['tip_daa'] - node['scanned_daa']
    require(node['scanned_daa'] > 0 and 0 <= gap == node['behind_daa'] <= 20000
            and node['last_ok_age_secs'] + elapsed < 180
            and node['tip_unchanged_secs'] + elapsed <= 600
            and (gap <= 2000 or node['scanned_unchanged_secs'] + elapsed <= 300)
            and node['last_error'] == '' and node['stall_reason'] == '',
            'Stale or conflicting chain measurements')
    verify_runtime_builds(record, profile['builds'])
    runtime = status['runtime_pair']
    now = int(time.time())
    require(runtime['schema'] == profile['schema'] and runtime['matched'] is True
            and runtime['reason'] == 'matched' and type(runtime['observed_at']) is int
            and type(runtime['expires_at']) is int and runtime['expires_at'] == profile['expires_at']
            and profile['reviewed_at'] <= runtime['observed_at'] <= now < runtime['expires_at']
            and now - runtime['observed_at'] < 90, 'Runtime review is unavailable or stale')
    # In Python, True == 1 and 3.0 == 3. Protocol fields must match in type too.
    observed = runtime['observed']
    require(observed == profile['builds'] and all(type(observed[k]) is type(v)
            for k, v in profile['builds'].items()), 'Runtime measurements differ from review')


def verify(root, manifest, trusted_sha256, receipt, *, pair_file=None, pair_sha256=None,
           policy_file=None, policy_sha256=None):
    require(manifest.is_file() and not manifest.is_symlink(), 'Missing manifest')
    raw = manifest.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == trusted_sha256, 'Manifest changed since review')
    expected = parse(raw)
    actual = release(root, expected['source'])
    require(actual == expected, 'Staged bytes differ from reviewed release')
    profile = verify_runtime(root, actual, pair_file, pair_sha256)
    rules = reviewed_requirements(root, actual['source'], policy_file, policy_sha256)
    verify_ci(receipt, actual['source'], rules)
    return actual, profile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path)
    sub = parser.add_subparsers(dest='operation', required=True)
    capture = sub.add_parser('inventory')
    capture.add_argument('pins', type=Path)
    check = sub.add_parser('verify')
    check.add_argument('manifest', type=Path)
    check.add_argument('digest')
    check.add_argument('checks', type=Path)
    args = parser.parse_args()
    if args.operation == 'inventory':
        print(json.dumps(release(args.stage, read(args.pins)), sort_keys=True, indent=2))
    else:
        verify(args.stage, args.manifest, args.digest, read(args.checks),
               pair_file=Path(os.environ.get('COVEX_RUNTIME_PAIR_FILE', '').strip()),
               pair_sha256=os.environ.get('COVEX_RUNTIME_PAIR_SHA256'),
               policy_file=Path(os.environ.get('COVEX_CI_POLICY_FILE', '').strip()),
               policy_sha256=os.environ.get('COVEX_CI_POLICY_SHA256'))
        print('Staged bytes, runtime profile and supplied CI records match. '
              'Verify record provenance and host state separately.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as err:
        sys.exit('Release verification stopped. '+str(err))
