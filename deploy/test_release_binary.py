"""Check the real optimized build in the offline build job, before staging."""
import argparse
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from release_set import check_backend, require


def verify(binary, revision):
    require(bool(re.fullmatch('[a-f0-9]{40}', revision)) and revision != '0'*40,
            'Invalid build revision')
    binary = binary.resolve(strict=True)
    check_backend(binary, revision)
    # This command is solely for binaries produced by the trusted local build.
    # Do not execute staged artifacts or use a runtime service environment.
    with TemporaryDirectory() as work:
        result = subprocess.run([binary, '--build-id'], cwd=work, timeout=10,
                                env={'GIT_COMMIT': '0'*40, 'HOME': work},
                                stdin=subprocess.DEVNULL, capture_output=True, check=True)
    require(result.stdout == f'covex-backend-source[{revision}]\n'.encode() and
            not result.stderr, 'Runtime build identity differs from the offline stamp')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('revision')
    args = parser.parse_args()
    verify(args.binary, args.revision)
