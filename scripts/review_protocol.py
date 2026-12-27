#!/usr/bin/env python3
"""Read-only comparison of local Kaspa sources. No policy writes or network calls."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / 'docs/opcode-release-policy.json'
REFERENCE = ROOT / 'docs/protocol-observations.json'
# Reviewed data only. Updating a pin requires a fresh comparison and review.
REVIEW_DIGEST = 'ae5bd392cfc4cd70665433ad9995a44836d4745aa0fe7da926d2a883baf095b6'
GUEST = 'b8d6de02c754180a66c350e6d882acbfdf4279a3'
OPCODES = 'crypto/txscript/src/opcodes/mod.rs'
PARAMETERS = 'consensus/core/src/config/params.rs'
PATTERN = re.compile(r'^\s*opcode\s+(?:\|(Op\w+)\|\s+)?(Op\w+)<(0x[0-9a-fA-F]{2}),\s*(\d+|u8|u16|u32)>', re.M)
SCOPES = ('crypto/txscript/src', 'crypto/field-tower/src', 'consensus/core/src/config',
          'crypto/txscript/errors/src', 'consensus/core/src/mass')
EXTRA = ('Cargo.lock', 'crypto/txscript/Cargo.toml', 'crypto/txscript/build.rs',
         'consensus/core/src/constants.rs', 'crypto/txscript/test-data/script_tests.json',
         'crypto/txscript/test-data/script_tests_pq.json')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(root, rel):
    path = root / rel
    if not path.resolve().is_relative_to(root) or path.is_symlink() or not path.is_file():
        raise ValueError('Unsafe source path ' + rel)
    return path.read_bytes()


def declarations(data):
    # Declaration and body hashes trigger a manual review. This parser does not
    # infer equivalence, actual interpreter behaviour, pricing or activation.
    matches = list(PATTERN.finditer(data))
    slots = {}
    for i, match in enumerate(matches):
        alias, name, byte, length = match.groups()
        key = f'{int(byte,16):02X}'
        if key in slots:
            raise ValueError('Duplicate opcode ' + key)
        end = matches[i+1].start() if i+1 < len(matches) else len(data)
        slots[key] = [name, alias, length, sha(data[match.end():end].encode())]
    if len(slots) != 256:
        raise ValueError(f'Incomplete opcode coverage ({len(slots)}/256)')
    return dict(sorted(slots.items()))


def capture(directory):
    root = Path(directory).resolve(strict=True)
    revision = subprocess.check_output(['git', '-C', str(root), 'rev-parse', '--verify', 'HEAD'], text=True).strip()
    inputs = {path for path in EXTRA if (root/path).exists()}
    for scope in SCOPES:
        inputs.update(str(path.relative_to(root)) for path in (root/scope).rglob('*.rs'))
    files = {path:sha(read(root,path)) for path in sorted(inputs)}
    body = read(root,OPCODES)
    params = read(root,PARAMETERS).decode()
    mainnet = re.search(r'pub const MAINNET_PARAMS: Params = Params \{(.*?)^\};', params, re.M | re.S)
    if not mainnet:
        raise ValueError('Cannot identify the mainnet parameter set')
    activation = re.findall(r'^\s*pq_activation:\s*([^,]+),', mainnet.group(1), re.M)
    return dict(revision=revision, files=files, slots=declarations(body.decode()),
                pq_mainnet=activation or ['no pq parameter'])


def difference(before, after):
    return [key for key in sorted(set(before) | set(after)) if before.get(key) != after.get(key)]


def compare(expected, actual):
    report = {}
    for role in ('released','branch'):
        old, new = expected[role], actual[role]
        report[role] = dict(revision_changed=old['revision'] != new['revision'],
                            changed_inputs=difference(old['files'],new['files']),
                            changed_slots=difference(old['slots'],new['slots']),
                            activation_changed=old['pq_mainnet'] != new['pq_mainnet'])
    return report


def reference_digest(reference):
    data = json.dumps(reference, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return sha(data.encode())


def validate_sources(content, release, branch):
    """Keep the article's source links bound to the reviewed snapshots."""
    kaspa = 'https://github.com/kaspanet/rusty-kaspa'
    guest = 'https://github.com/kaspanet/vprogs'
    runner = ('runner', GUEST, f'{guest}/blob/{GUEST}/runner/src/lib.rs')
    expected = {
        'foundation': ('release', release, f'{kaspa}/tree/{release}'),
        'scripting': ('opcodes', branch, f'{kaspa}/blob/{branch}/{OPCODES}#L1566-L1722'),
        'architecture': ('prototype', GUEST, f'{guest}/tree/{GUEST}'),
        'studio': runner,
        'execution': runner,
        'adoption': ('parameters', branch, f'{kaspa}/blob/{branch}/{PARAMETERS}#L598-L668'),
    }
    for track in content['tracks']:
        key = track['source']
        actual = key, track['revision'], content['sources'][key]
        if expected.pop(track['id'], None) != actual:
            raise ValueError('Review roadmap evidence for ' + str(track['id']))
    if expected or content['guest'] != GUEST:
        raise ValueError('Incomplete or changed roadmap references')


def validate(reference, policy, content):
    if reference_digest(reference) != REVIEW_DIGEST:
        raise ValueError('The reviewed interpreter record changed')
    if policy.get('automatic_activation') is not False or policy.get('network') != 'mainnet':
        raise ValueError('Unexpected production profile')
    for role in ('released','branch'):
        pin = policy['pins'][role]
        ref = reference[role]
        if (pin['commit'] != ref['revision'] or pin['interpreter_sha256'] != ref['files'][OPCODES]
                or pin['parameters_sha256'] != ref['files'][PARAMETERS]):
            raise ValueError('Pin mismatch for ' + role)
        if set(ref['slots']) != {f'{i:02X}' for i in range(256)}:
            raise ValueError('Incomplete table')
    a, b = reference['released'], reference['branch']
    validate_sources(content, a['revision'], b['revision'])
    if b['pq_mainnet'] != ['ForkActivation::never()'] or a['pq_mainnet'] != ['no pq parameter']:
        raise ValueError('Review the network activation change')
    changed = {k:b['slots'][k][0] for k in a['slots'] if a['slots'][k][:3] != b['slots'][k][:3]}
    if changed != {v['byte'].upper():k for k,v in policy['restricted'].items() if k != 'OpZkPrecompile.newFunding'}:
        raise ValueError('Policy and reference assignments differ')
    if (len(content['opcodes']) != len(changed)
            or {'0x'+byte: name for byte, name in changed.items()} != {r['byte']: r['name'] for r in content['opcodes']}
            or content['branch'] != policy['pins']['branch']['name']
            or content['reviewed'] != reference['reviewed_utc']
            or any(a['slots'][r['byte'][2:]][0] != r['released'] for r in content['opcodes'])
            or content['candidate'] != b['revision'] or content['releasedRevision'] != a['revision']
            or content['reference'] != policy['pins']['released']['tag'] or content['policy_input'] is not False):
        raise ValueError('Review dated editorial content')
    return dict(assignments=changed, review_body_changes=difference(a['slots'],b['slots']),
                inputs_for_review=difference(a['files'], b['files']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sources', nargs=2, metavar=('RELEASED','CANDIDATE'))
    args = parser.parse_args()
    reference = json.loads(REFERENCE.read_text())
    content = json.loads((ROOT/'frontend/src/lib/roadmap.json').read_text())
    delta = validate(reference,json.loads(PINS.read_text()),content)
    report = dict(automatic_activation=False, eligible_for_new_value=False,
                  slots_per_interpreter=256, comparison=delta, source_check='not supplied')
    if args.sources:
        actual = dict(zip(('released','branch'), map(capture,args.sources)))
        report['source_check'] = compare(reference,actual)
        report['matches'] = all(actual[k] == reference[k] for k in actual)
    print(json.dumps(report,indent=2))
    return 1 if report.get('matches') is False else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print('Protocol review blocked:', error, file=sys.stderr)
        sys.exit(2)
