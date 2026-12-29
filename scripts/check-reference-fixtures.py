"""Verify the independently supplied backend test inputs without executing them."""
import argparse
import hashlib
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

PIN = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f"
# The local bundle contains no transactions to submit or registry backups.
INPUTS = {
    ".": (5, "7e3fcdc859b3c5c4fcb0f3801276337a38ccf579d909e7f40c33a5fe2be184f5"),
    "event-templates": (1, "993b01024331143c0c78980903b9371acd2a4184d377a8a5f6622fd2841ab52b"),
    "event-templates/sources": (10, "c87ed85e0221cc2fef979291e59fce3a910976fef478da28a7d42d8d46763cb2"),
    "legacy-v5": (3, "b7262da1ea70f5ef6016536d2c5019f7b5176e6aea0ebfb023b1dc6e6b67ddda"),
    "legacy-v5/sources": (46, "94a962fcd742be0859bd4d214f82d99ac8cc267800302282b65530fd2aef23c7"),
}


def digest(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("Expected a regular file")
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            result.update(chunk)
    return result.hexdigest()


def inventory(directory):
    groups = {}
    if not stat.S_ISDIR(directory.lstat().st_mode):
        raise ValueError("Expected a private fixture directory")
    for folder, dirs, files in os.walk(directory, onerror=raise_error):
        root = Path(folder)
        for name in dirs:
            if not stat.S_ISDIR((root / name).lstat().st_mode):
                raise ValueError("Fixture directory link refused")
        group = root.relative_to(directory).as_posix()
        rows = [(name, digest(root / name)) for name in sorted(files)]
        hashed = hashlib.sha256()
        for name, value in rows:
            hashed.update(name.encode("utf-8") + b"\0" + bytes.fromhex(value))
        groups[group] = (len(rows), hashed.hexdigest())
    return groups


def raise_error(error):
    raise error


def verify(bundle, compiler, expected=INPUTS, pinned=PIN):
    actual = inventory(bundle)
    if set(expected) != set(actual):
        raise ValueError("Fixture directory inventory differs")
    for group, spec in expected.items():
        if actual[group] != spec:
            raise ValueError(f"Fixture count, name or content mismatch in {group}")
    if digest(compiler) != pinned or not os.access(compiler, os.X_OK):
        raise ValueError("Compiler identity or executable permission differs")
    return sum(row[0] for row in actual.values())


class FixtureChecks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "bundle"
        self.root.mkdir()
        self.item = self.root / "sample"
        self.item.write_bytes(b"fixture")
        self.compiler = Path(temp.name) / "compiler"
        self.compiler.write_bytes(b"inert")
        self.compiler.chmod(0o700)
        self.args = (self.root, self.compiler, inventory(self.root), digest(self.compiler))

    def test_exact(self):
        self.assertEqual(verify(*self.args), 1)

    def test_removal(self):
        self.item.unlink()
        self.assertRaises(ValueError, verify, *self.args)

    def test_changed_byte(self):
        self.item.write_bytes(b"fixturE")
        self.assertRaises(ValueError, verify, *self.args)

    def test_backup_present(self):
        (self.root / "backup").write_bytes(b"fixture")
        self.assertRaises(ValueError, verify, *self.args)

    def test_same_bytes_wrong_name(self):
        self.item.rename(self.root / "other")
        self.assertRaises(ValueError, verify, *self.args)

    def test_symlink_with_same_bytes(self):
        original = self.root.parent / "other"
        self.item.rename(original)
        self.item.symlink_to(original)
        self.assertRaises(ValueError, verify, *self.args)

    def test_directory_link(self):
        (self.root / "cycle").symlink_to(self.root, target_is_directory=True)
        self.assertRaises(ValueError, verify, *self.args)

    def test_same_size_compiler_replaced(self):
        self.compiler.write_bytes(b"other")
        self.assertRaises(ValueError, verify, *self.args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--selftest", action="store_true")
    parser.add_argument("--fixtures", type=Path)
    parser.add_argument("--silverc", type=Path)
    args = parser.parse_args()
    if args.selftest:
        if args.fixtures or args.silverc:
            parser.error("Use --selftest separately")
        return 0 if unittest.main(argv=[sys.argv[0]], exit=False).result.wasSuccessful() else 1
    if not args.fixtures or not args.silverc:
        parser.error("Supply --fixtures and --silverc")
    try:
        count = verify(args.fixtures, args.silverc)
    except ValueError as error:
        print(error, file=sys.stderr)
        return 1
    except OSError as error:
        print("Cannot read reference inputs", type(error).__name__, file=sys.stderr)
        return 2
    print(f"Verified {count} backend test inputs and the pinned compiler")
    return 0


if __name__ == "__main__":
    sys.exit(main())
