"""Copy an already reviewed public archive into a new, offline staging tree."""
import argparse
from pathlib import Path
import shutil
import tempfile
from release_set import checksum, contract_files, require


def stage(source, site):
    folders = ('covenant-src', 'covenant-spec')
    require(source.is_dir() and not source.is_symlink(), 'Expected public archive directory')
    require(site.is_dir() and not site.is_symlink() and (site/'index.html').is_file(),
            'Expected an offline site build')
    for folder in folders:
        dest = site/folder
        require(not dest.exists() and not dest.is_symlink(), 'Refusing to overwrite an existing archive')
    expected = contract_files()
    # Take only a dedicated archive. Reject extra files before reading their
    # bytes and reject links even when their targets have the expected digest.
    seen = set()
    for entry in source.rglob('*'):
        require(not entry.is_symlink(), 'Linked public archive entry')
        if not entry.is_dir():
            seen.add(entry.relative_to(source).as_posix())
    require(seen == set(expected), 'Unexpected or missing public archive member')
    with tempfile.TemporaryDirectory(dir=site) as directory:
        tmp = Path(directory)
        for name, digest in expected.items():
            src = source/name
            for part in src.relative_to(source).parents:
                require(not (source/part).is_symlink(), 'Linked archive directory')
            require(src.is_file() and not src.is_symlink(), 'Missing public archive member')
            dest = tmp/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
            require(checksum(dest) == digest, 'Public archive digest mismatch')
            dest.chmod(0o644)
        for sub in tmp.rglob('*'):
            if sub.is_dir():
                sub.chmod(0o755)
        for folder in folders:
            (tmp/folder).rename(site/folder)
    return len(expected)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('site', type=Path)
    args = parser.parse_args()
    print('Verified and staged', stage(args.source, args.site), 'published contract files')
