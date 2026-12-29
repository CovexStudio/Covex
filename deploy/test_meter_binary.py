"""Exercise a trusted local release build inside an offline Linux build job."""
import argparse
from hashlib import blake2b
from pathlib import Path
from struct import pack
import subprocess

from release_set import checksum, require


def field(data):
    return pack('<I', len(data)) + data


def record(redeem, *, version=0, coinbase=0, sigops=1):
    # Independent v0 encoding. Fictional input and output differ by 100,000
    # sompi. No external state, private keys, signatures or submission.
    lock = b'\xaa\x20' + blake2b(redeem, digest_size=32).digest() + b'\x87'
    witness = bytes([len(redeem)]) + redeem
    return (pack('<HQ', 0, 0) + field(b'covex-p2sh-spend') + pack('<H', 1)
            + b'\x71' * 32 + pack('<IQB', 0, 0, sigops) + field(witness)
            + pack('<QH', 10_000_000, version) + field(lock) + pack('<QB', 1, coinbase)
            + pack('<HQH', 1, 9_900_000, 0) + field(b'\x51') + pack('<H', 0))


def verify(binary, digest):
    require(binary.is_absolute() and checksum(binary) == digest, 'Unexpected meter build')
    launcher = ['/usr/bin/prlimit', '--as=268435456', '--cpu=2', '--core=0',
                '--fsize=0', '--nofile=32', '--', binary]

    def check(label, wire, expected=None, *options):
        result = subprocess.run([*launcher, *options], input=wire, cwd='/', timeout=3,
                                env={}, capture_output=True, check=False)
        require(not result.stderr, label + ' wrote diagnostics')
        if expected is None:
            require(result.returncode == 1 and not result.stdout, label + ' did not refuse cleanly')
        else:
            require(result.returncode == 0 and result.stdout == pack('<QQB', *expected),
                    label + ' returned incorrect native counters')

    good = record(b'\x51')
    check('one sigop', good, (35, 109999, 0))
    check('zero sigops', record(b'\x51', sigops=0), (35, 9999, 0))
    check('false predicate', record(b'\x00'))
    check('unknown version', record(b'\x51', version=1))
    check('non-boolean coinbase', record(b'\x51', coinbase=2))
    check('unexpected argument', good, None, 'unexpected')
    check('empty', b'')
    check('truncated', good[:-1])
    check('multiple', good + good)
    check('oversize', b'\x00' * (512 * 1024 + 1))
    require(checksum(binary) == digest, 'Meter changed while exercising the build')
    print('Native v0 meter passed two exact-cost checks and eight refusal checks.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('digest')
    args = parser.parse_args()
    verify(args.binary, args.digest)
