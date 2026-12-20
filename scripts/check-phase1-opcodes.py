"""Reconcile the Covex Atlas with a pinned Rusty Kaspa source and run offline P2SH probes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PINS = {
    '201d69b5a8de3db27b94b3e850a7ee62c4920532886c1d19544baed7fd163731': '2.1.0',
    '85c67bb171620c8bfb087d94444adcb7e9e153866fec0545ccdd0a012e4a6cfc': '2.0.1',
}
DISABLED = {0x80, 0x81, 0x8d, 0x8e, 0x98, 0x99}
ILLEGAL = {0x65, 0x66}
CRESCENDO = {0xb3, 0xb4, 0xb9, 0xbe, 0xbf, 0xc2, 0xc3}
RESTORED = {0x7e, 0x7f, 0x83, 0x84, 0x85, 0x86, 0x95, 0x96, 0x97}
COVENANT = {0xcb, 0xcc, 0xcf, 0xd0, 0xd1, 0xd2, 0xd3, 0xd5, 0xd6}
# Specialized valid witnesses are tested separately by upstream txscript.
SPECIAL = {0xa6, 0xad, 0xd4, 0xd7, 0xd8}


def state(row):
    i = row['byte']
    if i in DISABLED:
        return 'Disabled'
    if i in ILLEGAL:
        return 'Illegal'
    if i == 0xca or i >= 0xdb:
        return 'Unassigned'
    if row['fails']:
        return 'Trap'
    if i in CRESCENDO:
        return 'Crescendo'
    if i in RESTORED or row.get('activation'):
        return 'Toccata'
    return 'Base'


def probes(i, gate):
    """Return mode and positive / negative redeem hex for a fixed isolated transaction."""
    op = f'{i:02x}'
    if gate in ('Disabled', 'Illegal'):
        # The byte can occur as data. It cannot appear as an instruction even in a skipped arm.
        return 'data', '01' + op + '7551', '0063' + op + '6851'
    if gate in ('Unassigned', 'Trap') or i in SPECIAL:
        return 'skip', '0063' + op + '6851', op
    if 1 <= i <= 78:
        width = 0 if i < 76 else 1 << (i - 76)
        packed = op + (('01' + '00' * (width - 1) + 'ab') if width else 'ab' * i)
        n = 1 if width else i
        size = f'{80+n:02x}' if n <= 16 else f'01{n:02x}'
        return 'push', packed + '82' + size + '9d7551', packed[:-2]
    if i <= 0x60:
        return 'literal', op + '7551', op + '7500'
    if i in COVENANT:
        tests = {
            0xcb: '00cb519c', 0xcc: '0000cc009c', 0xcf: '00cf00d587',
            0xd0: '00cf d0 519c', 0xd1: '00cf 00d1 009c', 0xd2: '00cf d2 519c',
            0xd3: '00cf 00d3 009c', 0xd5: '00d500cf87', 0xd6: '00d6009c',
        }
        return 'covenant', tests[i].replace(' ', ''), op
    if 0xb2 <= i <= 0xc9:
        # Assert values, not just operand consumption. The native template
        # and v2.1 test share the same UTXO, output, DAA and outpoint.
        if i in (0xb2, 0xb3, 0xb4, 0xb5, 0xb7, 0xb9, 0xc4):
            one = i in (0xb3, 0xb4)
            return 'execute', op + ('519c' if one else '009c'), op + ('009c' if one else '519c')
        if i == 0xb6:
            return 'execute', op + '14' + '00' * 20 + '87', op + '14' + '01' * 20 + '87'
        if i == 0xb8:
            return 'execute', '0000b80087', '0051b8'
        expected = {
            0xba: '20' + '07' * 32 + '87', 0xbb: '009c', 0xbd: '08' + '00' * 8 + '87',
            0xbe: '0400e1f5059c', 0xbf: '00c387', 0xc0: '519c', 0xc1: '0087',
            0xc2: '04804a5d059c', 0xc3: '00bf87', 0xc5: '01259c', 0xc7: '01259c',
            0xc9: '559c',  # 4-byte redeem preceded by its direct PUSH4
        }
        if i == 0xbc:
            return 'execute', '000051bc5687', '000051bc5787'
        if i in (0xc6, 0xc8):
            return 'execute', '000053' + op + '030000aa87', '005251' + op
        return 'execute', '00' + op + expected[i], '4f' + op
    if i == 0x74:
        return 'execute', '5174519d5187', '5174529d5187'
    if i == 0x61:
        return 'execute', '51615187', '51615287'
    if i in (0xa9, 0xae, 0xaf):
        # VM accepts a zero-of-zero shape. Real multisig signatures have separate tests.
        return 'execute', '0000' + op + ('51' if i == 0xaf else ''), '5100' + op
    if i in (0xab, 0xac):
        return 'execute', '0000' + op + '91', '0000' + op
    if i in (0xb0, 0xb1):
        return 'execute', '00' + op + '51', '51' + op + '51'
    if i in (0xa7, 0xa8, 0xaa, 0xd9, 0xda):
        # Empty-message digests. Cross-check all five with the independent
        # browser library in opcodeCapabilities.test.js.
        operands, digest = {
            0xa7: ('0051', hashlib.blake2b(b'', key=bytes([1]), digest_size=32).hexdigest()),
            0xa8: ('00', hashlib.sha256(b'').hexdigest()),
            0xaa: ('00', hashlib.blake2b(b'', digest_size=32).hexdigest()),
            0xd9: ('00', 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262'),
            0xda: ('0020' + '00' * 32, 'a7f91ced0533c12cd59706f2dc38c2a8c39c007ae89ab6492698778c8684c483'),
        }[i]
        code = operands + op + '20'
        return 'execute', code + digest + '87', code + '00' * 32 + '87'
    if i in (0x96, 0x97):
        return 'execute', '5352' + op + '519c', '5300' + op
    shaped = {
        0x63: '51635168', 0x64: '00645168', 0x67: '006300675168', 0x68: '51635168',
        0x69: '516951', 0x6b: '516b6c', 0x6c: '526b6c', 0x6d: '51526d51',
        0x6e: '51526e6d6d51', 0x6f: '5152536f6d6d6d51', 0x70: '51525354706d6d6d51',
        0x71: '515253545556716d6d6d51', 0x72: '51525354726d6d51', 0x73: '517387',
        0x75: '517551', 0x76: '517687', 0x77: '5152775287', 0x78: '51527875528769',
        0x79: '51007987', 0x7a: '5152517a518769', 0x7b: '5152537b51886d51',
        0x7c: '51527c5188', 0x7d: '51527d6d5287', 0x7e: '51527e02010287',
        0x7f: '02010200517f5187', 0x82: '51828851', 0x83: '518301fe87',
        0x84: '5153845187', 0x85: '5152855387', 0x86: '5152865387',
        0x87: '515187', 0x88: '51518851', 0x8b: '518b5287', 0x8c: '528c5187',
        0x8f: '518f4f87', 0x90: '4f905187', 0x91: '0091', 0x92: '5192',
        0x93: '5253935587', 0x94: '5352945187', 0x95: '5253955687',
        0x9a: '51529a', 0x9b: '00519b', 0x9c: '51519c', 0x9d: '51519d51',
        0x9e: '51529e', 0x9f: '51529f', 0xa0: '5251a0', 0xa1: '5151a1', 0xa2: '5151a2',
        0xa3: '5152a35187', 0xa4: '5152a45287', 0xa5: '515152a5',
        0xcd: '5152cd02010087', 0xce: '020100ce5187',
    }
    return 'execute', shaped[i], op


def verify_engine(binary, row):
    def le(n):
        return n.to_bytes(8, 'little').hex()

    for accepted in (True, False):
        sample = row['accept'] if accepted else row['reject']
        if row['mode'] == 'covenant':
            cmd = ['covenant-spend', sample, '', '12' * 32, le(100_000_000), le(0), '0100', le(90_000_000), '51']
        else:
            cmd = ['witness', sample, le(0), le(0), '02']
        result = subprocess.run([binary, *cmd], capture_output=True, timeout=5)
        if result.returncode != (0 if accepted else 1):
            raise SystemExit(f"{row['name']} expected {'accept' if accepted else 'reject'} for {sample}, "
                             f"exit {result.returncode} {result.stderr[:120]!r}")


def matrix(path):
    source = path.read_bytes()
    version = PINS.get(hashlib.sha256(source).hexdigest())
    if not version:
        raise SystemExit('Unknown source hash. Review the engine changes before updating the version pins.')
    names = {}
    for line, text in enumerate(source.decode().splitlines(), 1):
        match = re.search(r'opcode (?:\|\w+\| )?(Op\w+)<0x(\w+),', text)
        if match:
            names[int(match[2], 16)] = match[1], line
    rows = json.loads(subprocess.check_output(['node', ROOT / 'scripts/phase1-opcode-reference.mjs']))
    if sorted(names) != list(range(256)) or len(rows) != 256:
        raise SystemExit('Incomplete opcode table')
    for i, row in enumerate(rows):
        name, line = names[i]
        if row['byte'] != i or row['name'] != name:
            raise SystemExit(f"0x{i:02x} mismatch between {row['name']} and {name}")
        tag = state(row)
        support = row['support']
        if tag != support['gate']:
            raise SystemExit(f'Activation mismatch for {name}')
        allowed = tag not in ('Disabled', 'Illegal', 'Unassigned')
        if allowed != row['admitted'] or row.get('activation') is False:
            raise SystemExit(f'Check admission of {name}')
        row['mode'], row['accept'], row['reject'] = probes(i, tag)
        row['gate'] = tag
        row['source'] = f'https://github.com/kaspanet/rusty-kaspa/blob/v{version}/crypto/txscript/src/opcodes/mod.rs#L{line}'
        fixtures = support['fixtures']
        row['compiler'] = ('Build ' + fixtures['build'][0] if fixtures['build'] else
                           'Studio ' + fixtures['studio'][0] if fixtures['studio'] else
                           'Lowered ' + fixtures['argent'][0] if fixtures['argent'] else
                           {'same-logic': 'Equivalent', 'stack': 'Stack'}.get(row.get('studio'),
                            'Raw' if allowed else 'Refused'))
        row['builder'] = 'refused' if not allowed else 'conditional only' if tag == 'Trap' else 'witness required'
        row['wallet'] = support['wallet']
        row['relay'] = support['relay']
    return rows


def capability_document(rows):
    """Public v1 export. Keep the existing --json probe format for native test runners."""
    profiles = {
        'refused': ['No editor plan', 'Refused as an instruction', 'No supported executable path'],
        'untaken-branch': ['Conditional script', 'Requires an alternative path', 'Fails if reached'],
        'ordinary-fixture': ['P2SH commitment', 'Requires a reviewed plan', 'Requires the correct witness and transaction'],
        'bound-fixture': ['P2SH with v1 context in probe', 'Check covenant bindings', 'Requires matching authorization and state for the demonstrated path'],
        'context-required': ['P2SH commitment only in SDK test', 'No general deployment proof', 'Requires external context or signature. Raw passing probe skips this byte'],
    }
    instructions = []
    for row in rows:
        i, gate, support = row['byte'], row['gate'], row['support']
        active = gate in ('Base', 'Crescendo', 'Toccata')
        left, _, right = row['stack'].partition('→')
        if row['stack'] == 'no change':
            left = right = ''
        profile = ('refused' if not row['admitted'] else 'untaken-branch' if gate == 'Trap'
                   else 'bound-fixture' if i in COVENANT else 'context-required' if i in SPECIAL else 'ordinary-fixture')
        construction, deployment, spending = profiles[profile]
        instructions.append({
            'byte': i, 'hex': row['hex'], 'name': row['name'],
            'consensus': gate, 'activation': gate if active else None,
            'canSucceedWhenReached': active, 'context': support['mode'], 'behavior': row['text'],
            'stack': {'input': left.strip() if active else None, 'output': right.strip() if active else None,
                      'minMain': support['mainItems'], 'minAlt': support['altItems'] if active else None},
            'limits': support['constraints'] or 'Global limits apply.',
            'compiler': {'fixtures': support['fixtures'], 'compileOnly': row['evidence']['compileOnly'],
                         'lessons': row['evidence']['lessons']},
            'assembly': row['admitted'], 'raw': support['raw'], 'simulation': support['simulation'],
            'construction': construction, 'deployment': deployment, 'spending': spending,
            'wallet': support['wallet'], 'relay': support['relay'], 'recovery': support['recovery'],
            'evidence': {'nativeSource': row['source'], 'sdkEnum': row['wasmName'],
                         'sdkP2sh': True, 'mode': row['mode'], 'accept': row['accept'],
                         'reject': row['reject'], 'rejectedWith': row['evidence']['rejectedWith']},
        })
    # Keep one instruction per line so changes to a byte are easy to review.
    meta = {
        'schema': 'covex.opcode-capabilities.v1',
        'network': {'id': 'mainnet', 'node': '2.1.0', 'era': 'post-Toccata',
                    'activationDaa': {'Base': None, 'Crescendo': 110165000, 'Toccata': 474165565}},
        'nativeSourceSha256': next(pin for pin, version in PINS.items() if version == '2.1.0'),
        'referenceVm': '2.0.1', 'sdk': '@onekeyfe/kaspa-wasm@1.0.2',
        'limits': {'editorRedeemBytes': 10000, 'combinedStackItems': 244, 'engineScriptBytes': 1000000,
                   'engineItemBytes': 1000000, 'signatureScriptBytes': 250000, 'scriptPublicKeyBytes': 10000,
                   'standardP2shScannedSigops': 15},
        'scope': 'Isolated evidence. No per-byte funding, relay, spending or independent recovery guarantee.',
    }
    prefix = json.dumps(meta, ensure_ascii=False, indent=2)[:-2]
    return prefix + ',\n  "instructions": [\n    ' + ',\n    '.join(
        json.dumps(item, ensure_ascii=False, separators=(',', ':')) for item in instructions
    ) + '\n  ]\n}\n'


def render(rows):
    yield 'Hex | Instruction | Gate and context | Main / alt | Stack | Meaning | SilverScript | Argent | Visual | Example'
    yield '---|---|---|---|---|---|---|---|---|---'
    for row in rows:
        sample = row['accept']
        if row['mode'] == 'push' and row['byte'] > 5 and row['byte'] <= 75:
            sample = row['hex'] + ' (ab × ' + str(row['byte']) + ') ' + sample[2 + 2 * row['byte']:]
        mode = row['mode'] if row['mode'] in ('skip', 'data', 'covenant') else ''
        stack = row['stack'].replace('|', r'\|')
        support = row['support']
        main = support['mainItems']
        depth = '—' if main is None else f"{main} / {support['altItems']}"
        argent = ', '.join(support['fixtures']['argent']) or '—'
        visual = ', '.join(support['fixtures']['visual']) or '—'
        yield (f"{row['hex']} | [{row['name']}]({row['source']}) | {row['gate']} ({support['mode']}) | "
               f"{depth} | `{stack}` | {row['text']} | {row['compiler']} | {argent} | {visual} | {mode} `{sample}`")


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('source', type=Path, help='Rusty Kaspa crypto/txscript/src/opcodes/mod.rs')
    args.add_argument('--engine', type=Path, help='Local Covex toccata-exec to run the positive and negative probes')
    fmt = args.add_mutually_exclusive_group()
    fmt.add_argument('--json', action='store_true', help='Emit all fields, including precise test inputs')
    fmt.add_argument('--check', action='store_true', help='Check the committed v2.1 matrix for drift')
    fmt.add_argument('--write', action='store_true', help='Refresh the generated v2.1 matrix table and explorer vectors')
    config = args.parse_args()
    table = matrix(config.source)
    if config.engine:
        for record in table:
            verify_engine(config.engine.resolve(), record)
        print('P2SH probes passed for 256 accept and 256 reject cases', file=sys.stderr)
    if config.json:
        print(json.dumps(table, ensure_ascii=False, indent=2))
    elif config.check or config.write:
        if '/v2.1.0/' not in table[0]['source']:
            raise SystemExit('Use the deployed v2.1.0 tag to refresh or check the documented matrix')
        doc = ROOT / 'docs/kaspa-capability-matrix.md'
        before = doc.read_text()
        intro, mark, _ = before.partition('<!-- generated opcode table -->')
        if not mark:
            raise SystemExit('Missing opcode table marker')
        updated = intro + mark + '\n\n' + '\n'.join(render(table)) + '\n'
        target = ROOT / 'frontend/src/lib/opcodeProbeIndex.js'
        vectors = '// Generated by scripts/check-phase1-opcodes.py for Rusty Kaspa v2.1.0. Mode, pass, fail.\nexport default [\n'
        for record in table:
            vectors += '  ' + json.dumps([record[key] for key in ('mode', 'accept', 'reject')]) + ',\n'
        vectors += '];\n'
        public = ROOT / 'docs/opcode-capabilities.json'
        export = capability_document(table)
        if config.write:
            public.write_text(export)
            doc.write_text(updated)
            target.write_text(vectors)
        elif before != updated or target.read_text() != vectors or public.read_text() != export:
            raise SystemExit('Capability matrix differs from the checked Atlas and UI. Review before running --write.')
        print('Matched 256 engine instructions, Atlas rows, UI references and WASM P2SH locks')
    else:
        print('\n'.join(render(table)))
